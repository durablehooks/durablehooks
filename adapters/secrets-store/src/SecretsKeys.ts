/**
 * The secrets keys a running Worker holds: one read per bound version of
 * the keyring (`SecretsKeyring`), each kept once it has read a key
 * (`CachedSecretsKey`), and which of them seals. The cipher is made on
 * these (`AeadCipher`), and the environment object says what it runs with
 * from them (`describe`).
 *
 * A version the Worker does not bind has no read here, so a row sealed
 * under it is unreadable to this Worker, never a defect.
 */
import type { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import { Effect, type Redacted } from "effect";
import * as SecretsKeyFingerprint from "./SecretsKeyFingerprint.ts";

/** One version's key, read when first needed and kept. */
export type KeyRead = Effect.Effect<
  Redacted.Redacted<Uint8Array>,
  SecretsKeyUnavailable
>;

export interface SecretsKeys {
  /** The version every secret is now encrypted with; one of `reads`. */
  readonly sealing: number;
  /** Every bound version's read, by version. */
  readonly reads: ReadonlyMap<number, KeyRead>;
}

/** One bound version, as `describe` says it. */
export interface BoundKey {
  readonly version: number;
  /**
   * The fingerprint of the key as this Worker read it
   * (`SecretsKeyFingerprint`), or `null` when it could not be read now.
   */
  readonly fingerprint: string | null;
}

/**
 * What a Worker runs with: the sealing version and each bound version with
 * its fingerprint, in order of version. Never a key. Reading a key here
 * keeps it as any other read does; one that cannot be read is said, and
 * fails nothing.
 */
export const describe = (keys: SecretsKeys) =>
  Effect.gen(function* () {
    const versions = [...keys.reads.keys()].sort((a, b) => a - b);
    const bound = yield* Effect.forEach(versions, (version) => {
      const read = keys.reads.get(version);
      return read === undefined
        ? Effect.succeed<BoundKey>({ version, fingerprint: null })
        : read.pipe(
            Effect.flatMap(SecretsKeyFingerprint.of),
            Effect.map((fingerprint): BoundKey => ({ version, fingerprint })),
            Effect.catchTag("SecretsKeyUnavailable", () =>
              Effect.succeed<BoundKey>({ version, fingerprint: null }),
            ),
          );
    });
    return { sealing: keys.sealing, keys: bound };
  });
