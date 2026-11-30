/**
 * An account mail in words: its subject, a plain-text body and the same
 * in simple HTML. Every mail says what its code is for, the code, how long
 * it works, and that it can be ignored if nobody asked for it.
 *
 * The HTML is a few paragraphs and nothing else: no image, no stylesheet,
 * no link to anywhere, so nothing is fetched when it is opened and nothing
 * in it can track whoever reads it. The plain text says the same, for a
 * reader that shows no HTML.
 *
 * The code is in the body only, never the subject, which a phone shows on
 * a locked screen. The address the mail is for is named in it, so whoever
 * reads it knows which account it is about.
 */
import { Duration, Match, Redacted, Schema } from "effect";
import {
  type AccountMail,
  codeLifetime,
  type PasswordResetCode,
  type VerificationCode,
} from "./AccountMail.ts";

export class RenderedMail extends Schema.Class<RenderedMail>(
  "@durablehooks/tenancy/RenderedMail",
)({
  subject: Schema.String,
  text: Schema.String,
  html: Schema.String,
}) {}

/** How long a code works, in words. */
const lasts = `${Duration.toMinutes(codeLifetime)} minutes`;

/** Text as HTML shows it, with nothing in it read as markup. */
const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** What a mail with a code says, before it is put in either form. */
interface Words {
  readonly subject: string;
  /** What the code is for, ending where the code follows. */
  readonly lead: string;
  readonly code: string;
  /** Where to enter it and how long it works. */
  readonly use: string;
  /** What happens if nobody asked for it. */
  readonly ignore: string;
}

const toText = (words: Words): string =>
  [words.lead, "", words.code, "", words.use, "", words.ignore, ""].join("\n");

const toHtml = (words: Words): string =>
  [
    "<!doctype html>",
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>',
    escape(words.subject),
    "</title></head>",
    "<body>",
    `<p>${escape(words.lead)}</p>`,
    `<p style="font-size:28px;font-weight:bold;letter-spacing:6px;font-family:monospace">${escape(words.code)}</p>`,
    `<p>${escape(words.use)}</p>`,
    `<p>${escape(words.ignore)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

const verification = (mail: VerificationCode): Words => ({
  subject: "Confirm your email address for Durablehooks",
  lead: `Your code to confirm ${mail.to} for Durablehooks is:`,
  code: Redacted.value(mail.code),
  use: `Enter it where you signed up or signed in. It works for ${lasts}.`,
  ignore:
    "If you did not ask for this, you can ignore this mail: nothing happens without the code.",
});

const passwordReset = (mail: PasswordResetCode): Words => ({
  subject: "Reset your Durablehooks password",
  lead: `Your code to set a new password for ${mail.to} on Durablehooks is:`,
  code: Redacted.value(mail.code),
  use: `Enter it where you asked to reset your password. It works for ${lasts}. Setting a new password signs you out everywhere you are signed in.`,
  ignore:
    "If you did not ask for this, you can ignore this mail: your password stays as it is.",
});

/** The mail in words. Every kind of mail has a case here. */
export const render = (mail: AccountMail): RenderedMail => {
  const words = Match.valueTags(mail, {
    VerificationCode: verification,
    PasswordResetCode: passwordReset,
  });
  return new RenderedMail({
    subject: words.subject,
    text: toText(words),
    html: toHtml(words),
  });
};
