/**
 * The alerts context's `Cipher`: an environment's alert webhook sealed
 * with AES-256-GCM, as its secrets are (`AeadCipher`), on the same keys.
 *
 * - **The environment's own key** (`DerivedKeys`): derived from the
 *   secrets key's sealing version and the environment's identifier, and
 *   opened with the version the row names, so a rotation of the secrets
 *   key reaches it as it reaches secrets (`Alerts.reseal`).
 * - **Bound to where it is stored.** The additional data GCM
 *   authenticates names what it is and whose (`["durablehooks alert
 *   webhook", environment]`), which no secret's does, so sealed bytes
 *   moved into a secret's row, or another environment's, do not open.
 * - **A fresh nonce each time,** 12 random bytes.
 *
 * Whatever fails to open is `WebhookUnreadable`, which carries nothing of
 * the bytes; a secrets key that cannot be read is `AlertsKeyUnavailable`.
 */
import {
  AlertsKeyUnavailable,
  Cipher,
  type SealedWebhook,
  WebhookUnreadable,
} from "@durablehooks/alerts/application/Cipher";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Option, Redacted } from "effect";
import { Aead, SecureRandom } from "effect/crypto";
import * as DerivedKeys from "./DerivedKeys.ts";
import type { SecretsKeys } from "./SecretsKeys.ts";

const utf8 = new TextEncoder();

/** The additional data a webhook is sealed with: what it is, and whose. */
const additionalData = (environmentId: EnvironmentId) =>
  utf8.encode(JSON.stringify(["durablehooks alert webhook", environmentId]));

/** The secrets key could not be read: said without the key. */
const unavailable = (error: { readonly message: string }) =>
  new AlertsKeyUnavailable({ message: error.message });

/** A cipher on the secrets keys a Worker binds (`SecretsKeySecret`). */
export const make = (keys: SecretsKeys) =>
  Effect.gen(function* () {
    const aead = yield* Aead.Aead;
    const random = yield* SecureRandom.SecureRandom;
    const derived = yield* DerivedKeys.make(keys);

    const encrypt = Effect.fn("AlertsCipher.encrypt")(function* (
      environmentId: EnvironmentId,
      url: Redacted.Redacted<string>,
    ) {
      const key = yield* derived
        .keyFor(keys.sealing, environmentId)
        .pipe(Effect.mapError(unavailable));
      if (Option.isNone(key)) {
        return yield* Effect.die(new Error("the sealing version is not bound"));
      }
      const nonce = yield* random.randomBytes(Aead.aes256Gcm.nonceLength);
      const ciphertext = yield* aead
        .encrypt(key.value, utf8.encode(Redacted.value(url)), {
          nonce,
          aad: additionalData(environmentId),
        })
        .pipe(Effect.orDie);
      return {
        ciphertext,
        nonce,
        keyVersion: keys.sealing,
      } satisfies SealedWebhook;
    });

    const decrypt = Effect.fn("AlertsCipher.decrypt")(function* (
      environmentId: EnvironmentId,
      sealed: SealedWebhook,
    ) {
      const unreadable = new WebhookUnreadable({});
      const key = yield* derived
        .keyFor(sealed.keyVersion, environmentId)
        .pipe(Effect.mapError(unavailable));
      if (Option.isNone(key)) {
        return yield* unreadable;
      }
      const plaintext = yield* aead
        .decrypt(key.value, sealed.ciphertext, {
          nonce: sealed.nonce,
          aad: additionalData(environmentId),
        })
        .pipe(Effect.mapError(() => unreadable));
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
        catch: () => unreadable,
      });
      if (text.length === 0) {
        return yield* unreadable;
      }
      return Redacted.make(text);
    });

    return Cipher.of({ encrypt, decrypt, sealingVersion: keys.sealing });
  });
