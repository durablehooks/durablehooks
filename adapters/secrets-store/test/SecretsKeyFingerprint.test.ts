/**
 * A key's fingerprint: the same for the same key wherever it is computed,
 * different for another key, short, and never any part of the key or of
 * a key the cipher derives from it. And what a Worker says it runs with
 * (`SecretsKeys.describe`): each bound version's fingerprint, or `null`
 * for one it cannot read now, and never a key.
 */
import { describe, expect, test } from "bun:test";
import { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import { Kdf } from "effect/crypto";
import { Hex } from "effect/encoding";
import * as SecretsKeyFingerprint from "../src/SecretsKeyFingerprint.ts";
import * as SecretsKeys from "../src/SecretsKeys.ts";

const key = (fill: number) => Redacted.make(new Uint8Array(32).fill(fill));

const fingerprint = (fill: number) =>
  SecretsKeyFingerprint.of(key(fill)).pipe(Effect.provide(Kdf.layerWebCrypto));

describe("SecretsKeyFingerprint", () => {
  it.live("is 16 hexadecimal characters, the same for one key", () =>
    Effect.gen(function* () {
      const one = yield* fingerprint(1);
      const again = yield* fingerprint(1);
      const other = yield* fingerprint(2);

      expect(one).toMatch(/^[0-9a-f]{16}$/);
      expect(again).toBe(one);
      expect(other).not.toBe(one);
    }),
  );

  it.live(
    "is no part of the key, nor of a key the cipher derives from it",
    () =>
      Effect.gen(function* () {
        const bytes = new Uint8Array(32);
        for (let at = 0; at < bytes.length; at++) {
          bytes[at] = (at * 37 + 11) % 256;
        }
        const master = Redacted.make(bytes);
        const printed = yield* SecretsKeyFingerprint.of(master).pipe(
          Effect.provide(Kdf.layerWebCrypto),
        );
        // The cipher's own derivation for an environment, as `AeadCipher`
        // makes it.
        const derived = yield* Effect.gen(function* () {
          const kdf = yield* Kdf.Kdf;
          return yield* kdf.derive(Kdf.hkdfSha256, bytes, {
            salt: new TextEncoder().encode("durablehooks/secrets"),
            info: new TextEncoder().encode(
              "durablehooks secrets key for env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
            ),
            length: 32,
          });
        }).pipe(Effect.provide(Kdf.layerWebCrypto));

        expect(Hex.encode(bytes)).not.toContain(printed);
        expect(Hex.encode(derived)).not.toContain(printed);
      }),
  );

  test("normalizes what a person types back", () => {
    expect(SecretsKeyFingerprint.normalize(" 0A1B 2c3d\n4E5F 6071 ")).toBe(
      "0a1b2c3d4e5f6071",
    );
  });
});

describe("SecretsKeys.describe", () => {
  it.live(
    "says the sealing version and each bound one's fingerprint, or null",
    () =>
      Effect.gen(function* () {
        const described = yield* SecretsKeys.describe({
          sealing: 2,
          reads: new Map<number, SecretsKeys.KeyRead>([
            [
              3,
              Effect.fail(new SecretsKeyUnavailable({ message: "unreadable" })),
            ],
            [2, Effect.succeed(key(2))],
            [1, Effect.succeed(key(1))],
          ]),
        }).pipe(Effect.provide(Kdf.layerWebCrypto));

        expect(described).toEqual({
          sealing: 2,
          keys: [
            { version: 1, fingerprint: yield* fingerprint(1) },
            { version: 2, fingerprint: yield* fingerprint(2) },
            { version: 3, fingerprint: null },
          ],
        });
        expect(JSON.stringify(described)).not.toContain(
          Hex.encode(new Uint8Array(32).fill(1)),
        );
      }),
  );
});
