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
 * Derived keys are kept, finished, by version and environment, for the
 * life of the cipher; the object makes one per instance, which is one
 * environment.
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
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Redacted } from "effect";
import { Aead, Kdf, SecureRandom } from "effect/crypto";
import type { KeyRead, SecretsKeys } from "./SecretsKeys.ts";

const utf8 = new TextEncoder();

/** HKDF's salt: fixed, as the input key is already uniformly random. */
const salt = utf8.encode("durablehooks/secrets");

/** What a derived key is for, and whose: HKDF's `info`. */
const infoFor = (environmentId: EnvironmentId) =>
  utf8.encode(`durablehooks secrets key for ${environmentId}`);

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
    const kdf = yield* Kdf.Kdf;
    const random = yield* SecureRandom.SecureRandom;

    const derived = new Map<string, Aead.Key>();

    /**
     * The environment's key under one version of the secrets key. Deriving
     * with a 32-byte input and fixed lengths cannot be refused, so a
     * refusal is a defect.
     */
    const keyFor = (
      version: number,
      read: KeyRead,
      environmentId: EnvironmentId,
    ) =>
      Effect.suspend(() => {
        const at = `${version}/${environmentId}`;
        const kept = derived.get(at);
        if (kept !== undefined) {
          return Effect.succeed(kept);
        }
        return Effect.gen(function* () {
          const master = yield* read;
          const bytes = yield* kdf
            .derive(Kdf.hkdfSha256, Redacted.value(master), {
              salt,
              info: infoFor(environmentId),
              length: Aead.aes256Gcm.keyLength,
            })
            .pipe(Effect.orDie);
          const key = yield* Aead.key(Aead.aes256Gcm, bytes).pipe(Effect.orDie);
          derived.set(at, key);
          return key;
        });
      });

    const sealingRead = keys.reads.get(keys.sealing);
    if (sealingRead === undefined) {
      return yield* Effect.die(
        new Error(`The sealing version ${keys.sealing} is not bound.`),
      );
    }

    const encrypt = Effect.fn("Cipher.encrypt")(function* (
      address: SecretAddress,
      secret: SigningSecret.SigningSecret,
    ) {
      const key = yield* keyFor(
        keys.sealing,
        sealingRead,
        address.environmentId,
      );
      const nonce = yield* random.randomBytes(Aead.aes256Gcm.nonceLength);
      const ciphertext = yield* aead
        .encrypt(key, utf8.encode(Redacted.value(secret)), {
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
      const read = keys.reads.get(sealed.keyVersion);
      if (read === undefined) {
        return yield* unreadable;
      }
      const key = yield* keyFor(sealed.keyVersion, read, address.environmentId);
      const plaintext = yield* aead
        .decrypt(key, sealed.ciphertext, {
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
