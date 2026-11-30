/**
 * The cipher secrets are stored with: a secret sealed and opened again, a
 * fresh nonce each time, and sealed bytes that do not open anywhere but
 * where they were sealed for (another environment, kind, name or version),
 * under another key, or once a byte is changed. Each of those is the typed
 * `SecretUnreadable`, never a defect, and never carries the bytes.
 *
 * Runs on WebCrypto, as a Worker does: nothing here moves a clock.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import type {
  SealedSecret,
  SecretAddress,
} from "@durablehooks/signatures/domain/SecretRecord";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { Effect, Exit, Layer, Redacted } from "effect";
import { Aead, Kdf, SecureRandom } from "effect/crypto";
import * as AeadCipher from "../src/AeadCipher.ts";

const WebCrypto = Layer.mergeAll(Aead.layerWebCrypto, Kdf.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

const keyOf = (fill: number) =>
  Effect.succeed(Redacted.make(new Uint8Array(32).fill(fill)));

const cipherWith = (fill: number) =>
  AeadCipher.make(keyOf(fill)).pipe(Effect.provide(WebCrypto));

const here: SecretAddress = {
  environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  kind: "source",
  name: "stripe",
  version: 1,
};

const text = "whsec_a_provider_secret_9f2c";
const secret = SigningSecret.make(text);

const flipped = (bytes: Uint8Array, at: number) => {
  const copy = new Uint8Array(bytes);
  copy[at] = (copy[at] ?? 0) ^ 1;
  return copy;
};

describe("AeadCipher", () => {
  it.live("seals a secret that opens again where it was sealed for", () =>
    Effect.gen(function* () {
      const cipher = yield* cipherWith(1);
      const sealed = yield* cipher.encrypt(here, secret);
      const opened = yield* cipher.decrypt(here, sealed);
      // Another instance on the same key opens it too: nothing is kept
      // but the key.
      const again = yield* (yield* cipherWith(1)).decrypt(here, sealed);

      expect(Redacted.value(opened)).toBe(text);
      expect(Redacted.value(again)).toBe(text);
      expect(sealed.keyVersion).toBe(1);
      expect(sealed.nonce.length).toBe(12);
      // The text and a 16-byte tag, and none of the text in the clear.
      expect(sealed.ciphertext.length).toBe(text.length + 16);
      expect(Buffer.from(sealed.ciphertext).includes(Buffer.from(text))).toBe(
        false,
      );
    }),
  );

  it.live("never uses a nonce twice, so one secret sealed twice differs", () =>
    Effect.gen(function* () {
      const cipher = yield* cipherWith(1);
      const one = yield* cipher.encrypt(here, secret);
      const two = yield* cipher.encrypt(here, secret);

      expect(one.nonce).not.toEqual(two.nonce);
      expect(one.ciphertext).not.toEqual(two.ciphertext);
    }),
  );

  it.live(
    "does not open sealed bytes anywhere else, under another key, or changed",
    () =>
      Effect.gen(function* () {
        const cipher = yield* cipherWith(1);
        const sealed = yield* cipher.encrypt(here, secret);
        const elsewhere: ReadonlyArray<[string, SecretAddress, SealedSecret]> =
          [
            [
              "another environment",
              {
                ...here,
                environmentId: EnvironmentId.make(
                  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD",
                ),
              },
              sealed,
            ],
            ["another name", { ...here, name: "github" }, sealed],
            ["another kind", { ...here, kind: "destination" }, sealed],
            ["another version", { ...here, version: 2 }, sealed],
            [
              "a changed ciphertext",
              here,
              { ...sealed, ciphertext: flipped(sealed.ciphertext, 0) },
            ],
            [
              "a changed tag",
              here,
              {
                ...sealed,
                ciphertext: flipped(
                  sealed.ciphertext,
                  sealed.ciphertext.length - 1,
                ),
              },
            ],
            [
              "a changed nonce",
              here,
              { ...sealed, nonce: flipped(sealed.nonce, 0) },
            ],
            [
              "a nonce of the wrong length",
              here,
              { ...sealed, nonce: sealed.nonce.subarray(0, 8) },
            ],
            [
              "a cut ciphertext",
              here,
              { ...sealed, ciphertext: sealed.ciphertext.subarray(0, 4) },
            ],
            [
              "a key version this build does not know",
              here,
              { ...sealed, keyVersion: 2 },
            ],
          ];

        for (const [what, address, bytes] of elsewhere) {
          const exit = yield* Effect.exit(cipher.decrypt(address, bytes));
          expect([what, Exit.isFailure(exit)]).toEqual([what, true]);
          const failed = yield* cipher
            .decrypt(address, bytes)
            .pipe(Effect.flip);
          expect([what, failed._tag]).toEqual([what, "SecretUnreadable"]);
          expect(failed).toMatchObject({
            kind: address.kind,
            name: address.name,
          });
          expect(JSON.stringify(failed)).not.toContain(text);
        }

        const otherKey = yield* (yield* cipherWith(2))
          .decrypt(here, sealed)
          .pipe(Effect.flip);
        expect(otherKey._tag).toBe("SecretUnreadable");
      }),
  );

  it.live("a key that cannot be read fails as SecretsKeyUnavailable", () =>
    Effect.gen(function* () {
      const cipher = yield* AeadCipher.make(
        Effect.fail(new SecretsKeyUnavailable({ message: "unreadable" })),
      ).pipe(Effect.provide(WebCrypto));

      const sealing = yield* cipher.encrypt(here, secret).pipe(Effect.flip);
      expect(sealing._tag).toBe("SecretsKeyUnavailable");
    }),
  );
});
