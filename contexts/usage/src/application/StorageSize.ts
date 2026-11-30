/**
 * The port that reads how large the environment's database is, for the
 * report. It is a reading, not a count: the ledger keeps the latest, and
 * it shows who is near the most an object may hold.
 *
 * Never a failure: a size that cannot be read is `null`, and the report
 * goes without it.
 */
import { Context, type Effect } from "effect";

export class StorageSize extends Context.Service<
  StorageSize,
  {
    /** The database's size in bytes, or `null` if it cannot be read. */
    readonly bytes: Effect.Effect<number | null>;
  }
>()("@durablehooks/usage/application/StorageSize") {}
