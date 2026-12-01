/**
 * The cipher an alert webhook is stored with: sealed and opened again on
 * the environment's own key, never opened in another environment, as a
 * secret, under another key, or changed (`WebhookUnreadable`, carrying
 * nothing of it), and opened under the version its row names, so a
 * rotation of the secrets key reaches it.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Redacted } from "effect";
import { Aead, Kdf, SecureRandom } from "effect/crypto";
import * as AeadCipher from "../src/AeadCipher.ts";
import * as AlertsCipher from "../src/AlertsCipher.ts";

const WebCrypto = Layer.mergeAll(Aead.layerWebCrypto, Kdf.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

const keyOf = (fill: number) =>
  Effect.succeed(Redacted.make(new Uint8Array(32).fill(fill)));

const keysOn = (versions: ReadonlyArray<number>, sealing: number) => ({
  sealing,
  reads: new Map(versions.map((version) => [version, keyOf(version)])),
});

const cipherOn = (versions: ReadonlyArray<number>, sealing: number) =>
  AlertsCipher.make(keysOn(versions, sealing)).pipe(Effect.provide(WebCrypto));

const here = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const there = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");
const url = "https://hooks.slack.com/services/T000/B000/abcdefghijklWXYZ";

describe("AlertsCipher", () => {
  it.live("seals a webhook that opens again for its environment", () =>
    Effect.gen(function* () {
      const cipher = yield* cipherOn([1], 1);
      const sealed = yield* cipher.encrypt(here, Redacted.make(url));
      const opened = yield* cipher.decrypt(here, sealed);

      expect(Redacted.value(opened)).toBe(url);
      expect(sealed.keyVersion).toBe(1);
      expect(sealed.nonce.length).toBe(12);
      expect(
        new TextDecoder().decode(sealed.ciphertext).includes("hooks.slack"),
      ).toBe(false);
      const again = yield* cipher.encrypt(here, Redacted.make(url));
      expect(again.nonce).not.toEqual(sealed.nonce);
    }),
  );

  it.live("opens nowhere else, and never as a secret", () =>
    Effect.gen(function* () {
      const cipher = yield* cipherOn([1], 1);
      const sealed = yield* cipher.encrypt(here, Redacted.make(url));

      const elsewhere = yield* cipher.decrypt(there, sealed).pipe(Effect.flip);
      expect(elsewhere._tag).toBe("WebhookUnreadable");

      const changed = new Uint8Array(sealed.ciphertext);
      changed[0] = (changed[0] ?? 0) ^ 1;
      const broken = yield* cipher
        .decrypt(here, { ...sealed, ciphertext: changed })
        .pipe(Effect.flip);
      expect(broken._tag).toBe("WebhookUnreadable");
      expect(JSON.stringify(broken)).not.toContain("hooks");

      const otherKey = yield* (yield* AlertsCipher.make(keysOn([1, 2], 2)).pipe(
        Effect.provide(WebCrypto),
      ))
        .decrypt(here, { ...sealed, keyVersion: 2 })
        .pipe(Effect.flip);
      expect(otherKey._tag).toBe("WebhookUnreadable");

      // The same keys, read by the signatures context's cipher as a
      // destination's secret: the additional data differs, so it does not
      // open.
      const secrets = yield* AeadCipher.make(keysOn([1], 1)).pipe(
        Effect.provide(WebCrypto),
      );
      const asSecret = yield* secrets
        .decrypt(
          { environmentId: here, kind: "destination", name: "x", version: 1 },
          sealed,
        )
        .pipe(Effect.flip);
      expect(asSecret._tag).toBe("SecretUnreadable");
      // And a secret's bytes do not open as a webhook.
      const secret = yield* secrets.encrypt(
        { environmentId: here, kind: "source", name: "x", version: 1 },
        SigningSecret.make(url),
      );
      const asWebhook = yield* cipher.decrypt(here, secret).pipe(Effect.flip);
      expect(asWebhook._tag).toBe("WebhookUnreadable");
    }),
  );

  it.live(
    "opens each row with the version it names, and seals with the sealing one",
    () =>
      Effect.gen(function* () {
        const old = yield* (yield* cipherOn([1], 1)).encrypt(
          here,
          Redacted.make(url),
        );
        const rotated = yield* cipherOn([1, 2], 2);
        expect(Redacted.value(yield* rotated.decrypt(here, old))).toBe(url);
        const fresh = yield* rotated.encrypt(here, Redacted.make(url));
        expect(fresh.keyVersion).toBe(2);
        expect(rotated.sealingVersion).toBe(2);
        const retired = yield* (yield* cipherOn([2], 2))
          .decrypt(here, old)
          .pipe(Effect.flip);
        expect(retired._tag).toBe("WebhookUnreadable");
      }),
  );

  it.live("a key that cannot be read is AlertsKeyUnavailable", () =>
    Effect.gen(function* () {
      const cipher = yield* AlertsCipher.make({
        sealing: 1,
        reads: new Map([
          [
            1,
            Effect.fail(new SecretsKeyUnavailable({ message: "unreadable" })),
          ],
        ]),
      }).pipe(Effect.provide(WebCrypto));
      const failed = yield* cipher
        .encrypt(here, Redacted.make(url))
        .pipe(Effect.flip);
      expect(failed._tag).toBe("AlertsKeyUnavailable");
    }),
  );
});
