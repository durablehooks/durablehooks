/**
 * The port to where an environment's webhook data is kept, for what the
 * control plane does to it as a whole: suspend it, resume it, delete it,
 * and re-encrypt its secrets under the secrets key's sealing version, or
 * ask it which versions of that key it runs with.
 *
 * The store decides and enforces these. Whether an environment is
 * suspended is the store's own record; the directory only keeps a copy. So
 * the use cases write the store first and the directory after, and both
 * writes are harmless to repeat. This context never sees what the store
 * holds.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, Schema } from "effect";
import { type KeyInUse, NotAskedReason } from "../domain/KeyRotation.ts";

/** The environment's store was deleted: it holds nothing, and refuses. */
export class EnvironmentStoreGone extends Schema.TaggedError<EnvironmentStoreGone>()(
  "EnvironmentStoreGone",
  { environmentId: EnvironmentId },
) {}

/**
 * The environment's store could not do what was asked, for a reason that
 * asking again may put right.
 */
export class EnvironmentStoreUnavailable extends Schema.TaggedError<EnvironmentStoreUnavailable>()(
  "EnvironmentStoreUnavailable",
  { environmentId: EnvironmentId, reason: NotAskedReason },
) {}

export class EnvironmentStore extends Context.Service<
  EnvironmentStore,
  {
    /**
     * Stops the environment accepting or sending anything, and answers
     * since when it is stopped: suspending twice keeps the first time.
     */
    readonly suspend: (
      id: EnvironmentId,
    ) => Effect.Effect<DateTime.Utc, PersistenceError>;

    /** Lets the environment accept and send again. */
    readonly resume: (
      id: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Deletes everything the environment holds, for good, and leaves it
     * refusing everything. Purging one already purged, or one that never
     * held anything, succeeds.
     */
    readonly purge: (
      id: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * The versions of the secrets key the store runs with: the one it
     * encrypts with and each it binds, by fingerprint. Never a key.
     */
    readonly secretsKeys: (id: EnvironmentId) => Effect.Effect<
      {
        readonly sealing: number;
        readonly keys: ReadonlyArray<KeyInUse>;
      },
      EnvironmentStoreGone | EnvironmentStoreUnavailable
    >;

    /**
     * Re-encrypts every secret the environment holds under a version other
     * than the sealing one, and says how many it did and how many did not
     * decrypt (left as they were). Harmless to repeat: a second run
     * re-encrypts none.
     */
    readonly resealSecrets: (
      id: EnvironmentId,
    ) => Effect.Effect<
      { readonly resealed: number; readonly unreadable: number },
      EnvironmentStoreGone | EnvironmentStoreUnavailable
    >;
  }
>()("@durablehooks/tenancy/application/EnvironmentStore") {}
