/**
 * The mail an account is sent: what it says, as data, before anything has
 * worded it (`RenderedMail`) or sent it (the `Mailer` port).
 *
 * There are four kinds. Two carry a code: one that proves an address
 * belongs to the person signing up or in, and one that lets them set a new
 * password. Two carry a link, to the dashboard: an invitation to join a
 * workspace, from a member of it, and word from an operator that an address
 * may now create an account. Each is a tagged class in the `AccountMail`
 * union, so adding a kind is a class here and a case in
 * `RenderedMail.render`, which fails to compile until it has one.
 *
 * A code is a secret: whoever has it can take the account. It is kept as
 * `Redacted`, so a mail that is logged, put in a span or printed shows
 * `<redacted>` where the code is, and only the words of the mail itself
 * read it out. A link is not: it names an invitation, which only the
 * account with the invited address can see or answer, and the address the
 * mail went to.
 */
import { Duration, Schema } from "effect";
import { WorkspaceRole } from "./WorkspaceRole.ts";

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

/** An address to the dashboard, which is all a link in a mail may be. */
const Link = Schema.String.check(
  Schema.isPattern(/^https?:\/\/\S+$/, { message: "Expected a link" }),
);

/** A member's invitation to join their workspace, with its one link. */
export class WorkspaceInvitation extends Schema.TaggedClass<WorkspaceInvitation>()(
  "WorkspaceInvitation",
  {
    to: To,
    workspace: Schema.String,
    inviter: Schema.Struct({ name: Schema.String, email: Schema.String }),
    role: WorkspaceRole,
    link: Link,
  },
) {}

/** Word that an operator let this address create an account, and where. */
export class SignUpInvitation extends Schema.TaggedClass<SignUpInvitation>()(
  "SignUpInvitation",
  {
    to: To,
    link: Link,
  },
) {}

/** Any mail an account is sent. */
export const AccountMail = Schema.Union([
  VerificationCode,
  PasswordResetCode,
  WorkspaceInvitation,
  SignUpInvitation,
]);
export type AccountMail = typeof AccountMail.Type;
