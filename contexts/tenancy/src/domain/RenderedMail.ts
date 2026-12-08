/**
 * An account mail in words: its subject, a plain-text body and the same
 * in simple HTML. Each is short, as a transactional mail is: a subject
 * that says what it is, one line of context naming the address, the code
 * or the link, when it expires, and one line for whoever did not ask for
 * it ("Didn't ask for this? Ignore this email.").
 *
 * The HTML is a few paragraphs and nothing else: no image, no stylesheet,
 * so nothing is fetched when it is opened and nothing in it can track
 * whoever reads it. A mail with a link has that one link, to the
 * dashboard, written out in full as its own text too, so a reader can see
 * where it leads. The plain text says the same, for a reader that shows no
 * HTML.
 *
 * A code is in the body only, never the subject, which a phone shows on a
 * locked screen. The address the mail is for is named in its first line,
 * with a space on either side, so whoever reads it knows which account it
 * is about (and the tests find a stage's mail by it).
 *
 * Names in an invitation (the workspace's, the inviter's) are what people
 * typed: each is put on one line, and escaped in the HTML.
 */
import { Duration, Match, Redacted, Schema } from "effect";
import {
  type AccountMail,
  codeLifetime,
  type PasswordResetCode,
  type SignUpInvitation,
  type VerificationCode,
  type WorkspaceInvitation,
} from "./AccountMail.ts";
import { invitationLifetime } from "./Invitation.ts";

export class RenderedMail extends Schema.Class<RenderedMail>(
  "@durablehooks/tenancy/RenderedMail",
)({
  subject: Schema.String,
  text: Schema.String,
  html: Schema.String,
}) {}

/** How long a code works, in words. */
const lasts = `${Duration.toMinutes(codeLifetime)} minutes`;

/** How long an invitation works, in words. */
const invitationLasts = `${Duration.toDays(invitationLifetime)} days`;

/** Text as HTML shows it, with nothing in it read as markup. */
const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** A name someone typed, on one line and trimmed. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What a mail says, before it is put in either form. */
interface Words {
  readonly subject: string;
  /** Why it was sent, in one line naming the address. */
  readonly lead: string;
  /** The code, or the link: what the mail is for. */
  readonly carries: { readonly code: string } | { readonly link: string };
  /** When it expires, and what to do with it, if anything needs saying. */
  readonly use?: string;
  /** What happens if nobody asked for it. */
  readonly ignore: string;
}

const carried = (words: Words): string =>
  "code" in words.carries ? words.carries.code : words.carries.link;

const toText = (words: Words): string =>
  [
    words.lead,
    "",
    carried(words),
    "",
    ...(words.use === undefined ? [] : [words.use, ""]),
    words.ignore,
    "",
  ].join("\n");

const carriedHtml = (words: Words): string =>
  "code" in words.carries
    ? `<p style="font-size:28px;font-weight:bold;letter-spacing:6px;font-family:monospace">${escape(words.carries.code)}</p>`
    : `<p><a href="${escape(words.carries.link)}">${escape(words.carries.link)}</a></p>`;

const toHtml = (words: Words): string =>
  [
    "<!doctype html>",
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>',
    escape(words.subject),
    "</title></head>",
    "<body>",
    `<p>${escape(words.lead)}</p>`,
    carriedHtml(words),
    ...(words.use === undefined ? [] : [`<p>${escape(words.use)}</p>`]),
    `<p>${escape(words.ignore)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

const verification = (mail: VerificationCode): Words => ({
  subject: "Confirm your email address for Durablehooks",
  lead: `Use this code to confirm ${mail.to} on Durablehooks.`,
  carries: { code: Redacted.value(mail.code) },
  use: `Expires in ${lasts}.`,
  ignore: "Didn't ask for this? Ignore this email.",
});

const passwordReset = (mail: PasswordResetCode): Words => ({
  subject: "Reset your Durablehooks password",
  lead: `Use this code to set a new password for ${mail.to} on Durablehooks.`,
  carries: { code: Redacted.value(mail.code) },
  use: `Expires in ${lasts}. A new password signs you out everywhere.`,
  ignore:
    "Didn't ask for this? Ignore this email. Your password stays the same.",
});

/** The role an invitation gives, as a sentence says it. */
const asRole = {
  owner: "an owner",
  admin: "an admin",
  member: "a member",
} as const;

const workspaceInvitation = (mail: WorkspaceInvitation): Words => {
  const inviter = oneLine(mail.inviter.name);
  const workspace = oneLine(mail.workspace);
  return {
    subject: `${inviter} invited you to ${workspace} on Durablehooks`,
    lead: `${inviter} (${mail.inviter.email}) invited ${mail.to} to join ${workspace} on Durablehooks as ${asRole[mail.role]}.`,
    carries: { link: mail.link },
    use: `Expires in ${invitationLasts}. Sign in or sign up with this address to accept.`,
    ignore: "Didn't expect this? Ignore this email.",
  };
};

const signUpInvitation = (mail: SignUpInvitation): Words => ({
  subject: "You can now create a Durablehooks account",
  lead: `You can now sign up as ${mail.to} on Durablehooks.`,
  carries: { link: mail.link },
  ignore: "Didn't expect this? Ignore this email.",
});

/** The mail in words. Every kind of mail has a case here. */
export const render = (mail: AccountMail): RenderedMail => {
  const words = Match.valueTags(mail, {
    VerificationCode: verification,
    PasswordResetCode: passwordReset,
    WorkspaceInvitation: workspaceInvitation,
    SignUpInvitation: signUpInvitation,
  });
  return new RenderedMail({
    subject: words.subject,
    text: toText(words),
    html: toHtml(words),
  });
};
