/**
 * The object's own key-value storage, as the object's code uses it: the
 * marker a deleted environment keeps and its final reports
 * (`EnvironmentCore.ts`), which environment it is, the milestones decided
 * (`Milestones.ts`) and each alarm asker's time (`Alarm.ts`). And the size
 * of its SQLite database, which usage reports.
 *
 * A port, so the object's code runs on Durable Object storage when
 * deployed (`EnvironmentLive.ts` fills it from `state.storage`) and on a
 * stand-in in a test. Values are kept as the runtime keeps them, by
 * structured clone: plain data only.
 *
 * Nothing here fails: Durable Object storage throws for a broken object,
 * which is a defect, not something a caller acts on.
 */
import { Context, type Effect } from "effect";

export class ObjectStorage extends Context.Service<
  ObjectStorage,
  {
    /** The value under `key`, or `undefined`. Unchecked: the caller says. */
    readonly get: <T = unknown>(key: string) => Effect.Effect<T | undefined>;
    /** The values under `keys` that are there, by key. */
    readonly getMany: <T = unknown>(
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, T>>;
    readonly put: (key: string, value: unknown) => Effect.Effect<void>;
    /** Every entry, written together. */
    readonly putAll: (
      entries: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<void>;
    readonly delete: (key: string) => Effect.Effect<void>;
    readonly deleteMany: (keys: ReadonlyArray<string>) => Effect.Effect<void>;
    /** Empties storage: every key, and the database with them. */
    readonly deleteAll: Effect.Effect<void>;
    /**
     * The size of the object's SQLite database, in bytes. A reading, which
     * may fail: the caller decides what that means.
     */
    readonly databaseSize: Effect.Effect<number, unknown>;
  }
>()("@durablehooks/environment/ObjectStorage") {}
