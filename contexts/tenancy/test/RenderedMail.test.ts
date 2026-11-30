/**
 * Every account mail in words: what the code is for, the code, that it
 * works for 10 minutes, that it can be ignored, in plain text and in HTML
 * that fetches nothing.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import {
  type AccountMail,
  PasswordResetCode,
  VerificationCode,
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
      expect(verification.text).toContain(
        "Your code to confirm mara@example.com for Durablehooks is:",
      );
      expect(reset.subject).toBe("Reset your Durablehooks password");
      expect(reset.text).toContain(
        "Your code to set a new password for mara@example.com on Durablehooks is:",
      );
      expect(reset.text).toContain("signs you out everywhere");
      for (const mail of [verification, reset]) {
        expect(mail.text).toContain("\n042917\n");
        expect(mail.text).toContain("It works for 10 minutes.");
        expect(mail.text).toContain(
          "If you did not ask for this, you can ignore this mail",
        );
        expect(mail.html).toContain(">042917</p>");
        expect(mail.html).toContain("It works for 10 minutes.");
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
});
