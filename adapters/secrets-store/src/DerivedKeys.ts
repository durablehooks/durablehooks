/**
 * An environment's own keys, derived from the secrets keys a Worker binds:
 * AES-256-GCM keys made with HKDF-SHA256 from one version of the secrets
 * key and the environment's identifier, so one environment's sealed bytes,
 * copied into another's database, do not open there.
 *
 * Shared by the two ciphers on those keys: the signatures context's
 * (`AeadCipher`, secrets) and the alerts context's (`AlertsCipher`, the
 * alert webhook). Each binds what it seals to where it is stored with
 * additional data of its own, so neither opens the other's bytes.
 *
 * Derived keys are kept, finished, by version and environment, for the
 * life of what made them; the object makes one per instance, which is one
 * environment.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Option, Redacted } from "effect";
import { Aead, Kdf } from "effect/crypto";
import type { SecretsKeys } from "./SecretsKeys.ts";

const utf8 = new TextEncoder();

/** HKDF's salt: fixed, as the input key is already uniformly random. */
const salt = utf8.encode("durablehooks/secrets");

/** What a derived key is for, and whose: HKDF's `info`. */
const infoFor = (environmentId: EnvironmentId) =>
  utf8.encode(`durablehooks secrets key for ${environmentId}`);

/** Derives and keeps the environments' keys, on `keys`. */
export const make = (keys: SecretsKeys) =>
  Effect.gen(function* () {
    const kdf = yield* Kdf.Kdf;
    const derived = new Map<string, Aead.Key>();

    if (!keys.reads.has(keys.sealing)) {
      return yield* Effect.die(
        new Error(`The sealing version ${keys.sealing} is not bound.`),
      );
    }

    /**
     * The environment's key under one version of the secrets key, `None`
     * for a version this Worker does not bind. Deriving with a 32-byte
     * input and fixed lengths cannot be refused, so a refusal is a defect.
     */
    const keyFor = (version: number, environmentId: EnvironmentId) =>
      Effect.suspend(() => {
        const read = keys.reads.get(version);
        if (read === undefined) {
          return Effect.succeed(Option.none<Aead.Key>());
        }
        const at = `${version}/${environmentId}`;
        const kept = derived.get(at);
        if (kept !== undefined) {
          return Effect.succeed(Option.some(kept));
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
          return Option.some(key);
        });
      });

    return { sealing: keys.sealing, keyFor } as const;
  });

/** An environment's keys, as `make` gives them. */
export type DerivedKeys = Effect.Success<ReturnType<typeof make>>;
