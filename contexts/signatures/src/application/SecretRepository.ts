/**
 * The port to an environment's stored secrets: encrypted, by kind and
 * name, in versions.
 *
 * A write is conditional. The use case reads, encrypts the new secret for
 * the next version (the version is bound into its ciphertext), then writes
 * only if nothing was added under that name meanwhile: encrypting is waited
 * on, and other calls to the environment run while it is. A write that
 * finds a newer version writes nothing and says so, and the use case reads
 * again. Re-encrypting a row under another key (`reseal`) is conditional
 * the same way, on the row's sealed bytes as they were read.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { SecretEvent } from "../domain/SecretEvent.ts";
import type {
  SealedSecret,
  SecretKind,
  SecretRecord,
  StoredSecret,
} from "../domain/SecretRecord.ts";

/** What is stored under one name, as one read found it. */
export interface SecretsOfName {
  /**
   * Those accepted at the moment asked about, the current one first, then
   * the previous ones newest first.
   */
  readonly inForce: ReadonlyArray<StoredSecret>;
  /** The newest version ever stored under the name that is still kept; 0 for none. */
  readonly latestVersion: number;
}

/** One row's sealed bytes replaced: the same secret, sealed again. */
export interface SecretResealing {
  readonly kind: SecretKind;
  readonly name: string;
  readonly version: number;
  /** The sealed bytes as read; the write is refused if they have changed. */
  readonly from: SealedSecret;
  readonly to: SealedSecret;
}

/** One change to a name's secrets: a new current secret. */
export interface SecretChange {
  readonly kind: SecretKind;
  readonly name: string;
  /** When it is made: what is no longer accepted then is deleted. */
  readonly at: DateTime.Utc;
  /** `latestVersion` as read; the write is refused if it has moved. */
  readonly expectedVersion: number;
  /** Provider setup may install its first key only on the routing it reserved. */
  readonly reservationVersion?: number;
  /** The new current secret, at `expectedVersion + 1`. */
  readonly add: StoredSecret;
  /**
   * What becomes of the current one: accepted until then beside the new
   * one, or, when none, deleted with every previous one, so the new one
   * is the only secret of the name.
   */
  readonly currentUntil: Option.Option<DateTime.Utc>;
  /**
   * Secrets deleted with the change, whatever `currentUntil` keeps: those
   * holding the very secret being added, which is not kept beside itself.
   * The current one among them is deleted rather than kept, so
   * `currentUntil` then ends nothing, and the other previous ones keep
   * their ends. Each is named by its version and the sealed bytes as read,
   * not its version alone: a version is used again once every secret of
   * the name was removed, so a row of the same version stored meanwhile
   * may hold another secret. The write is refused, as for a moved
   * `expectedVersion`, unless every one of them is still stored as read.
   */
  readonly drop: ReadonlyArray<StoredSecret>;
  readonly events: ReadonlyArray<SecretEvent>;
}

export class SecretRepository extends Context.Service<
  SecretRepository,
  {
    /** One name's secrets accepted at `at`, and its newest version. */
    readonly read: (
      kind: SecretKind,
      name: string,
      at: DateTime.Utc,
    ) => Effect.Effect<SecretsOfName, PersistenceError>;

    /**
     * Applies a change, with its events, in one transaction, unless a
     * version newer than `expectedVersion` was stored meanwhile. Answers
     * whether it was applied.
     */
    readonly write: (
      change: SecretChange,
    ) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Deletes every secret of a name, with the events when there was any.
     * Answers how many were deleted.
     */
    readonly remove: (
      kind: SecretKind,
      name: string,
      events: ReadonlyArray<SecretEvent>,
    ) => Effect.Effect<number, PersistenceError>;

    /**
     * Every secret stored, accepted now or not, whose sealed bytes are not
     * under `keyVersion`, with those bytes.
     */
    readonly sealedOtherwise: (
      keyVersion: number,
    ) => Effect.Effect<ReadonlyArray<StoredSecret>, PersistenceError>;

    /**
     * Replaces one row's sealed bytes, only if the row is still there and
     * still holds `from`. Writes nothing to the change log. Answers whether
     * it was applied.
     */
    readonly reseal: (
      resealing: SecretResealing,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Every secret accepted at `at`, of every name: never the sealed bytes. */
    readonly list: (
      at: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<SecretRecord>, PersistenceError>;
  }
>()("@durablehooks/signatures/application/SecretRepository") {}
