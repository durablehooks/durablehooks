/**
 * The mail an account is sent: what it says, as data, before anything has
 * worded it (`RenderedMail`) or sent it (the `Mailer` port).
 *
 * For now there are two kinds, and both carry a code: one that proves an
 * address belongs to the person signing up or in, and one that lets them
 * set a new password. Each is a tagged class in the `AccountMail` union, so
 * adding a kind (an invitation, later) is a class here and a case in
 * `RenderedMail.render`, which fails to compile until it has one.
 *
 * A code is a secret: whoever has it can take the account. It is kept as
 * `Redacted`, so a mail that is logged, put in a span or printed shows
 * `<redacted>` where the code is, and only the words of the mail itself
 * read it out.
 */
import { Duration, Schema } from "effect";

/** How long a code is good for, from when it was last sent. */
export const codeLifetime = Duration.minutes(10);

/** How many wrong tries void a code. */
export const codeTries = 3;

/** How many digits a code has. */
export const codeLength = 6;

/** A code as it is typed: six digits, and nothing else. */
export const Code = Schema.String.check(
  Schema.isPattern(/^\d{6}$/, { message: "Expected a code of six digits" }),
);

/** The address a mail is sent to, as the sign-in system holds it. */
const To = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/, {
    message: "Expected an email address",
  }),
);

/** A code that proves the address belongs to whoever is signing up or in. */
export class VerificationCode extends Schema.TaggedClass<VerificationCode>()(
  "VerificationCode",
  {
    to: To,
    code: Schema.Redacted(Code),
  },
) {}

/** A code that lets whoever has the address set a new password. */
export class PasswordResetCode extends Schema.TaggedClass<PasswordResetCode>()(
  "PasswordResetCode",
  {
    to: To,
    code: Schema.Redacted(Code),
  },
) {}

/** Any mail an account is sent. */
export const AccountMail = Schema.Union([VerificationCode, PasswordResetCode]);
export type AccountMail = typeof AccountMail.Type;
