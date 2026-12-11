/**
 * Sending an account its mail, at most one a minute and five an hour to
 * any one address.
 *
 * The sign-in system asks for a code to be sent from several places:
 * signing up, signing in to an account whose address is not confirmed,
 * asking again, and a password reset. Whatever asks, an address that was
 * sent a code less than a minute ago, or five within the hour, is not sent
 * another (`held`), so nobody can fill a stranger's mailbox by asking over
 * and over, from however many places. Both are kept in the control
 * database (`CodeMailRepository`), so they hold across every isolate.
 *
 * The hour does not bound guessing: the sign-in system stores a new code
 * when one is asked for after the last was used up, before it asks for the
 * mail, so a held mail still leaves a new code with new tries. Guessing is
 * bounded by `CodeTries`, fifteen tries an hour at an address.
 *
 * A held mail is not an error: the code sent less than a minute ago still
 * works (the sign-in system sends the same code again while it is good),
 * and the caller answers as it would have. A mail that could not be sent
 * gives its place back before failing, so asking again is not held back by
 * a mail that never left.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Duration, Effect, Layer } from "effect";
import type { AccountMail } from "../domain/AccountMail.ts";
import { normalizeAddress } from "../domain/Operator.ts";
import { CodeMailRepository } from "./CodeMailRepository.ts";
import { Mailer, type MailNotSent } from "./Mailer.ts";

/**
 * How long after a code is sent to an address before it is sent another.
 * A local stack under test may give a shorter one (`layerWith`), so a
 * journey that asks for two codes in a row need not wait the minute out;
 * a deployed stage always keeps this one.
 */
export const codeMailInterval = Duration.minutes(1);

/** How many codes an address is sent within one hour. */
export const codeMailsAnHour = 5;

/** Whether a mail was sent, or held back by the minute or the hour. */
export type Sent = "sent" | "held";

export class AccountMails extends Context.Service<
  AccountMails,
  {
    /**
     * Sends a mail, unless its address was sent a code within the minute
     * or has had its five for the hour.
     */
    readonly send: (
      mail: AccountMail,
    ) => Effect.Effect<Sent, MailNotSent | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/AccountMails") {
  /** Account mail with `interval` between two codes to an address. */
  static readonly layerWith = (interval: Duration.Duration) =>
    Layer.effect(
      AccountMails,
      Effect.gen(function* () {
        const mailer = yield* Mailer;
        const sent = yield* CodeMailRepository;

        const send = Effect.fn("AccountMails.send")(function* (
          mail: AccountMail,
        ) {
          yield* Effect.annotateCurrentSpan(
            "durablehooks.mail.kind",
            mail._tag,
          );
          const address = normalizeAddress(mail.to);
          const now = yield* DateTime.now;
          const limits = {
            since: DateTime.subtractDuration(now, interval),
            hourSince: DateTime.subtractDuration(now, Duration.hours(1)),
            hourly: codeMailsAnHour,
          };
          if (!(yield* sent.claim(address, now, limits))) {
            return "held" as const;
          }
          yield* mailer
            .send(mail)
            .pipe(
              Effect.tapError(() =>
                sent.release(address, now).pipe(Effect.ignore),
              ),
            );
          return "sent" as const;
        });

        return AccountMails.of({ send });
      }),
    );

  /** Account mail as a deployed stage sends it: one code a minute. */
  static readonly layer = AccountMails.layerWith(codeMailInterval);
}
