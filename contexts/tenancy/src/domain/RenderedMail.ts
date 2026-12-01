/**
 * An account mail in words: its subject, a plain-text body and the same
 * in simple HTML. A mail with a code says what the code is for, the code,
 * how long it works, and that it can be ignored if nobody asked for it. A
 * mail with a link says who sent it and why, the link, what opening it
 * does, and that it can be ignored too.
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
  /** Why it was sent, naming the address, ending where what follows is. */
  readonly lead: string;
  /** The code, or the link: what the mail is for. */
  readonly carries: { readonly code: string } | { readonly link: string };
  /** What to do with it, and for how long. */
  readonly use: string;
  /** What happens if nobody asked for it. */
  readonly ignore: string;
}

const carried = (words: Words): string =>
  "code" in words.carries ? words.carries.code : words.carries.link;

const toText = (words: Words): string =>
  [words.lead, "", carried(words), "", words.use, "", words.ignore, ""].join(
    "\n",
  );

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
    `<p>${escape(words.use)}</p>`,
    `<p>${escape(words.ignore)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

const verification = (mail: VerificationCode): Words => ({
  subject: "Confirm your email address for Durablehooks",
  lead: `Your code to confirm ${mail.to} for Durablehooks is:`,
  carries: { code: Redacted.value(mail.code) },
  use: `Enter it where you signed up or signed in. It works for ${lasts}.`,
  ignore:
    "If you did not ask for this, you can ignore this mail: nothing happens without the code.",
});

const passwordReset = (mail: PasswordResetCode): Words => ({
  subject: "Reset your Durablehooks password",
  lead: `Your code to set a new password for ${mail.to} on Durablehooks is:`,
  carries: { code: Redacted.value(mail.code) },
  use: `Enter it where you asked to reset your password. It works for ${lasts}. Setting a new password signs you out everywhere you are signed in.`,
  ignore:
    "If you did not ask for this, you can ignore this mail: your password stays as it is.",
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
    lead: `${inviter} (${mail.inviter.email}) invited ${mail.to} to join the workspace ${workspace} on Durablehooks, as ${asRole[mail.role]}. To accept, open:`,
    carries: { link: mail.link },
    use: `Sign in there with this address, or create an account with it if you have none, and you can accept or decline. The invitation works for ${invitationLasts}.`,
    ignore:
      "If you do not know who this is, you can ignore this mail: nothing happens unless you accept.",
  };
};

const signUpInvitation = (mail: SignUpInvitation): Words => ({
  subject: "You can now create a Durablehooks account",
  lead: `The address ${mail.to} may now create an account on Durablehooks. To sign up, open:`,
  carries: { link: mail.link },
  use: "You will be sent a code to confirm the address as you sign up.",
  ignore:
    "If you did not expect this, you can ignore this mail: no account is made unless you sign up.",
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
