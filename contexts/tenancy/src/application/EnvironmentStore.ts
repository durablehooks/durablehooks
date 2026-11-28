/**
 * The port to where an environment's webhook data is kept, for what the
 * control plane does to it as a whole: suspend it, resume it, delete it.
 *
 * The store decides and enforces these. Whether an environment is
 * suspended is the store's own record; the directory only keeps a copy. So
 * the use cases write the store first and the directory after, and both
 * writes are harmless to repeat. This context never sees what the store
 * holds.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";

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
  }
>()("@durablehooks/tenancy/application/EnvironmentStore") {}
