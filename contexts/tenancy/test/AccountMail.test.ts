/**
 * An account mail as data: a code is six digits, and it stays a secret
 * wherever the mail is printed, logged or encoded for a span.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Exit, Formatter, Redacted, Schema } from "effect";
import {
  AccountMail,
  PasswordResetCode,
  VerificationCode,
} from "../src/domain/AccountMail.ts";

const decode = Schema.decodeUnknownExit(AccountMail);

describe("AccountMail", () => {
  it.effect("a code is six digits and nothing else", () =>
    Effect.sync(() => {
      const mail = (code: string) => ({
        _tag: "VerificationCode",
        to: "mara@example.com",
        code: Redacted.make(code),
      });

      expect(Exit.isSuccess(decode(mail("042917")))).toBe(true);
      for (const code of ["42917", "0429171", "04291a", " 042917", ""]) {
        expect(Exit.isFailure(decode(mail(code)))).toBe(true);
      }
    }),
  );

  it.effect("is sent to an address", () =>
    Effect.sync(() => {
      const mail = (to: string) => ({
        _tag: "PasswordResetCode",
        to,
        code: Redacted.make("042917"),
      });

      expect(Exit.isSuccess(decode(mail("mara@example.com")))).toBe(true);
      expect(Exit.isFailure(decode(mail("mara")))).toBe(true);
      expect(Exit.isFailure(decode(mail("mara @example.com")))).toBe(true);
    }),
  );

  it.effect("never shows its code when printed or encoded", () =>
    Effect.sync(() => {
      const mails = [
        new VerificationCode({
          to: "mara@example.com",
          code: Redacted.make("042917"),
        }),
        new PasswordResetCode({
          to: "mara@example.com",
          code: Redacted.make("042917"),
        }),
      ];

      for (const mail of mails) {
        expect(Formatter.format(mail)).not.toContain("042917");
        expect(JSON.stringify(mail)).not.toContain("042917");
        expect(Redacted.value(mail.code)).toBe("042917");
      }
    }),
  );
});
