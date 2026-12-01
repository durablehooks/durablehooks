/**
 * The alerts context's `AlertMailer` on Cloudflare Email Sending: a
 * `send_email` binding on the alerter Worker, allowed to send from the one
 * address the deployment names (`MailFrom`), as account mail is.
 *
 * The binding exists only when the setting does: with no sender, `bind`
 * answers `None`, no binding is made, and the alerter drops alerts by mail
 * (a deployment that sends no mail offers none). Under `alchemy dev` and
 * the tests the binding is the local simulator's, which writes each
 * message under `.alchemy/local/email` instead of sending it.
 *
 * A send the binding refuses or that fails is `NotSentNow`, with the
 * binding's own message, which never holds the mail.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  type AlertMail,
  AlertMailer,
} from "@durablehooks/alerts/application/AlertMailer";
import { NotSentNow } from "@durablehooks/alerts/application/SendFailures";
import { RuntimeContext } from "alchemy";
import { Effect, Option } from "effect";
import { senderName, type Sender } from "./AccountMailer.ts";
import * as MailFrom from "./MailFrom.ts";

/** The name the binding has on the Worker. */
export const bindingName = "AlertMail";

/** The `AlertMailer`, sending from `from` through `sender`. */
export const make = (sender: Sender, from: string): AlertMailer["Service"] =>
  AlertMailer.of({
    send: Effect.fn("AlertMailer.send")(function* (mail: AlertMail) {
      yield* sender
        .send({
          from: { name: senderName, email: from },
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        })
        .pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.mapError((error) => new NotSentNow({ reason: error.message })),
        );
    }),
  });

/**
 * Binds the sender to the Worker being constructed, if the deployment has
 * one, and gives the `AlertMailer` on it. For a Worker's outer Effect,
 * with `Cloudflare.Email.SendBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const from = yield* MailFrom.setting;
  if (Option.isNone(from)) {
    return Option.none<AlertMailer["Service"]>();
  }
  const descriptor = yield* Cloudflare.Email.SendEmail(bindingName, {
    allowedSenderAddresses: [from.value],
  });
  const sender = yield* Cloudflare.Email.Send(descriptor);
  return Option.some(make(sender, from.value));
});
