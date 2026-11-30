/**
 * The port that sends an account one mail (`AccountMail`): a code to
 * confirm an address, or one to reset a password. The adapter words it
 * with `RenderedMail.render` and hands it to whatever delivers mail.
 *
 * A mail that could not be handed over fails with `MailNotSent`, which the
 * sign-in system answers as "try again" (503), never as sent. Its reason
 * is the sender's own message, and never carries the mail or its code.
 */
import { Context, type Effect, Schema } from "effect";
import type { AccountMail } from "../domain/AccountMail.ts";

/** The mail could not be handed to the service that delivers it. */
export class MailNotSent extends Schema.TaggedError<MailNotSent>()(
  "MailNotSent",
  {
    /** Why, in the sending service's words. Never the mail's contents. */
    reason: Schema.String,
  },
) {}

export class Mailer extends Context.Service<
  Mailer,
  {
    /** Sends one mail to the address it names. */
    readonly send: (mail: AccountMail) => Effect.Effect<void, MailNotSent>;
  }
>()("@durablehooks/tenancy/application/Mailer") {}
