/**
 * A secret: what is shown in its place, and ours, made as Standard
 * Webhooks libraries take them.
 */
import { describe, expect, test } from "bun:test";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted, Schema } from "effect";
import * as SigningSecret from "../src/domain/SigningSecret.ts";

describe("SigningSecret", () => {
  test("shows its last four, and of a short one less", () => {
    expect(SigningSecret.lastFour(SigningSecret.make("whsec_abcdef9f2c"))).toBe(
      "9f2c",
    );
    expect(SigningSecret.lastFour(SigningSecret.make("12345678"))).toBe("78");
    expect(SigningSecret.lastFour(SigningSecret.make("abc"))).toBe("");
  });

  test("never prints itself, nor encodes to JSON", () => {
    const secret = SigningSecret.make("whsec_do_not_print");
    expect(Bun.inspect(secret)).not.toContain("do_not_print");
    expect(JSON.stringify({ secret })).not.toContain("do_not_print");
    expect(() =>
      Schema.encodeSync(Schema.toCodecJson(SigningSecret.SigningSecret))(
        secret,
      ),
    ).toThrow();
  });

  it.effect("makes ours as whsec_ and the base64 of 32 random bytes", () =>
    Effect.gen(function* () {
      const first = yield* SigningSecret.generate();
      const second = yield* SigningSecret.generate();
      const text = Redacted.value(first);
      expect(text).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
      expect(Buffer.from(text.slice(6), "base64")).toHaveLength(32);
      expect(text).not.toBe(Redacted.value(second));
    }).pipe(Effect.provide(CryptoAtOnce)),
  );
});
