/**
 * Tenancy's `Mailer` on Cloudflare Email Sending: a `send_email` binding
 * on the Worker that sends account mail, allowed to send from the one
 * address the deployment names (`MailFrom`) and no other, to anyone.
 *
 * The binding exists only when the setting does. With no sender there is
 * no `send_email` binding at all, so a deploy to an account with no
 * sending domain asks nothing of Email Sending, and `bind` answers `None`:
 * the sign-in system then runs as it did before there was mail.
 *
 * Under `alchemy dev` and the integration tests, Alchemy puts the binding
 * on its local simulator, which checks a message as Cloudflare would (the
 * sender allowed, a well-formed message) and writes it to a file under
 * `.alchemy/local/email` instead of sending it.
 *
 * Each mail is worded by `RenderedMail.render` and sent as plain text with
 * an HTML part. A send the binding refuses or that fails is `MailNotSent`,
 * with the binding's own message, which never holds the mail or its code.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Mailer, MailNotSent } from "@durablehooks/tenancy/application/Mailer";
import type { AccountMail } from "@durablehooks/tenancy/domain/AccountMail";
import { render } from "@durablehooks/tenancy/domain/RenderedMail";
import { RuntimeContext } from "alchemy";
import { Effect, Option } from "effect";
import * as MailFrom from "./MailFrom.ts";

/** The name the binding has on the Worker. */
export const bindingName = "AccountMail";

/** Who account mail says it is from, beside the address. */
export const senderName = "Durablehooks";

/** What this module needs of the binding: to send one message. */
export type Sender = Pick<Cloudflare.Email.SendClient, "send">;

/** The `Mailer`, sending from `from` through `sender`. */
export const make = (sender: Sender, from: string): Mailer["Service"] =>
  Mailer.of({
    send: Effect.fn("Mailer.send")(function* (mail: AccountMail) {
      yield* Effect.annotateCurrentSpan("durablehooks.mail.kind", mail._tag);
      const { subject, text, html } = render(mail);
      yield* sender
        .send({
          from: { name: senderName, email: from },
          to: mail.to,
          subject,
          text,
          html,
        })
        .pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.mapError(
            (error) => new MailNotSent({ reason: error.message }),
          ),
        );
    }),
  });

/**
 * Binds the sender to the Worker being constructed, if the deployment has
 * one, and gives the `Mailer` on it. For a Worker's outer Effect, with
 * `Cloudflare.Email.SendBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const from = yield* MailFrom.setting;
  if (Option.isNone(from)) {
    return Option.none<Mailer["Service"]>();
  }
  const descriptor = yield* Cloudflare.Email.SendEmail(bindingName, {
    allowedSenderAddresses: [from.value],
  });
  const sender = yield* Cloudflare.Email.Send(descriptor);
  return Option.some(make(sender, from.value));
});
