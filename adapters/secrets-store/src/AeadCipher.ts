/**
 * The signatures context's `Cipher`: AES-256-GCM, with `effect/crypto`.
 *
 * - **A key per environment.** A row is encrypted with a key derived
 *   (HKDF-SHA256) from a secrets key and the environment's identifier, so
 *   one environment's rows, copied into another's database, do not decrypt
 *   there.
 * - **Bound to where it is stored.** The row's environment, kind, name and
 *   version are the additional data GCM authenticates, so sealed bytes
 *   moved to another name or another version do not decrypt either.
 * - **A fresh nonce each time,** 12 random bytes. A name is set a handful
 *   of times in its life, far from the 2^32 messages a random GCM nonce is
 *   safe for under one key.
 * - **By the keyring** (`SecretsKeyring`). Every secret is encrypted with
 *   the sealing version, which is stored with the row (`keyVersion`), and
 *   decrypted with the version its row names. A row sealed under a version
 *   this Worker does not bind is unreadable, not a defect: retired, or from
 *   a keyring newer than this deploy. Re-encrypting moves rows to the
 *   sealing version (`Secrets.reseal`), which asks `sealingVersion`.
 *
 * Whatever fails to decrypt (a wrong key, a wrong place, a changed byte) is
 * `SecretUnreadable`, which names the kind and name and carries nothing of
 * the bytes. A secrets key that cannot be read is `SecretsKeyUnavailable`.
 *
 * The keys are the environment's own (`DerivedKeys`), which the alerts
 * context's cipher (`AlertsCipher`) is made on too, binding what it seals
 * with additional data of its own.
 */
import {
  Cipher,
  SecretUnreadable,
} from "@durablehooks/signatures/application/Cipher";
import type {
  SealedSecret,
  SecretAddress,
} from "@durablehooks/signatures/domain/SecretRecord";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { Effect, Option, Redacted } from "effect";
import { Aead, SecureRandom } from "effect/crypto";
import * as DerivedKeys from "./DerivedKeys.ts";
import type { SecretsKeys } from "./SecretsKeys.ts";

const utf8 = new TextEncoder();

/**
 * The additional data a row is sealed with: where it is stored, as a JSON
 * array, so no two places can be written the same way.
 */
const additionalData = (address: SecretAddress) =>
  utf8.encode(
    JSON.stringify([
      "durablehooks secret",
      address.environmentId,
      address.kind,
      address.name,
      address.version,
    ]),
  );

/** A cipher on the secrets keys a Worker binds (`SecretsKeySecret`). */
export const make = (keys: SecretsKeys) =>
  Effect.gen(function* () {
    const aead = yield* Aead.Aead;
    const random = yield* SecureRandom.SecureRandom;
    const derived = yield* DerivedKeys.make(keys);

    const encrypt = Effect.fn("Cipher.encrypt")(function* (
      address: SecretAddress,
      secret: SigningSecret.SigningSecret,
    ) {
      const key = yield* derived.keyFor(keys.sealing, address.environmentId);
      // The sealing version is bound: `DerivedKeys.make` checked.
      if (Option.isNone(key)) {
        return yield* Effect.die(new Error("the sealing version is not bound"));
      }
      const nonce = yield* random.randomBytes(Aead.aes256Gcm.nonceLength);
      const ciphertext = yield* aead
        .encrypt(key.value, utf8.encode(Redacted.value(secret)), {
          nonce,
          aad: additionalData(address),
        })
        // Only a nonce or a text of a size GCM refuses, neither of which
        // this makes.
        .pipe(Effect.orDie);
      return { ciphertext, nonce, keyVersion: keys.sealing };
    });

    const decrypt = Effect.fn("Cipher.decrypt")(function* (
      address: SecretAddress,
      sealed: SealedSecret,
    ) {
      const unreadable = new SecretUnreadable({
        kind: address.kind,
        name: address.name,
      });
      const key = yield* derived.keyFor(
        sealed.keyVersion,
        address.environmentId,
      );
      if (Option.isNone(key)) {
        return yield* unreadable;
      }
      const plaintext = yield* aead
        .decrypt(key.value, sealed.ciphertext, {
          nonce: sealed.nonce,
          aad: additionalData(address),
        })
        .pipe(Effect.mapError(() => unreadable));
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
        catch: () => unreadable,
      });
      if (text.length === 0) {
        return yield* unreadable;
      }
      return SigningSecret.make(text);
    });

    return Cipher.of({ encrypt, decrypt, sealingVersion: keys.sealing });
  });
