/**
 * Every account mail in words: what the code is for, the code, that it
 * expires in 10 minutes, that it can be ignored, in plain text and in HTML
 * that fetches nothing. An invitation says who sent it, to what, and its
 * one link, in both forms, and nothing someone typed is read as markup.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import {
  type AccountMail,
  PasswordResetCode,
  SignUpInvitation,
  VerificationCode,
  WorkspaceInvitation,
} from "../src/domain/AccountMail.ts";
import { render } from "../src/domain/RenderedMail.ts";

const code = Redacted.make("042917");

const mails: ReadonlyArray<AccountMail> = [
  new VerificationCode({ to: "mara@example.com", code }),
  new PasswordResetCode({ to: "mara@example.com", code }),
];

describe("RenderedMail", () => {
  it.effect("says what the code is for, the code, and for how long", () =>
    Effect.sync(() => {
      const verification = render(mails[0]!);
      const reset = render(mails[1]!);

      expect(verification.subject).toBe(
        "Confirm your email address for Durablehooks",
      );
      expect(verification.text.split("\n")[0]).toBe(
        "Use this code to confirm mara@example.com on Durablehooks.",
      );
      expect(reset.subject).toBe("Reset your Durablehooks password");
      expect(reset.text.split("\n")[0]).toBe(
        "Use this code to set a new password for mara@example.com on Durablehooks.",
      );
      expect(reset.text).toContain("A new password signs you out everywhere.");
      for (const mail of [verification, reset]) {
        expect(mail.text).toContain("\n042917\n");
        expect(mail.text).toContain("Expires in 10 minutes.");
        expect(mail.text).toContain("Didn't ask for this? Ignore this email.");
        expect(mail.html).toContain(">042917</p>");
        expect(mail.html).toContain("Expires in 10 minutes.");
      }
    }),
  );

  it.effect("keeps the code out of the subject", () =>
    Effect.sync(() => {
      for (const mail of mails) {
        expect(render(mail).subject).not.toContain("042917");
      }
    }),
  );

  it.effect("writes HTML that loads nothing from anywhere", () =>
    Effect.sync(() => {
      for (const mail of mails) {
        const { html } = render(mail);
        expect(html.startsWith("<!doctype html>")).toBe(true);
        for (const remote of [
          "<img",
          "<link",
          "<script",
          "src=",
          "href=",
          "url(",
          "http",
        ]) {
          expect(html).not.toContain(remote);
        }
      }
    }),
  );

  it.effect("reads nothing in the address as markup", () =>
    Effect.sync(() => {
      const { html } = render(
        new VerificationCode({ to: "<b>mara</b>@example.com", code }),
      );

      expect(html).not.toContain("<b>");
      expect(html).toContain("&lt;b&gt;mara&lt;/b&gt;@example.com");
    }),
  );

  it.effect(
    "an invitation to a workspace says who sent it, to what, as what, and its one link",
    () =>
      Effect.sync(() => {
        const link =
          "https://www.example.test/app/invitations/abc123?email=ines%40example.com";
        const mail = render(
          new WorkspaceInvitation({
            to: "ines@example.com",
            workspace: "Acme\nPayments",
            inviter: { name: "Mara <b>", email: "mara@example.com" },
            role: "admin",
            link,
          }),
        );

        expect(mail.subject).toBe(
          "Mara <b> invited you to Acme Payments on Durablehooks",
        );
        expect(mail.text.split("\n")[0]).toBe(
          "Mara <b> (mara@example.com) invited ines@example.com to join Acme Payments on Durablehooks as an admin.",
        );
        expect(mail.text).toContain(`\n${link}\n`);
        expect(mail.text).toContain("Expires in 7 days.");
        expect(mail.html).toContain(`<a href="${link}">${link}</a>`);
        expect(mail.html).not.toContain("<b>");
        expect(mail.html.match(/href=/g)).toHaveLength(1);
        expect(mail.html).not.toContain("src=");
      }),
  );

  it.effect("word that an address may sign up carries the sign-up link", () =>
    Effect.sync(() => {
      const link =
        "https://www.example.test/app/sign-up?email=ines%40example.com";
      const mail = render(
        new SignUpInvitation({ to: "ines@example.com", link }),
      );

      expect(mail.subject).toBe("You can now create a Durablehooks account");
      expect(mail.text.split("\n")[0]).toBe(
        "You can now sign up as ines@example.com on Durablehooks.",
      );
      expect(mail.text).toContain(`\n${link}\n`);
      expect(mail.html).toContain(`<a href="${link}">${link}</a>`);
    }),
  );
});
