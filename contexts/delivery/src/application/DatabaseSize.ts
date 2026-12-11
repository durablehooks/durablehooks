/**
 * The port that reads how large the environment's database is, so
 * retention can keep it under the storage ceiling whatever the limits say
 * (`Pruning`, docs/billing.md, "The storage ceiling"). Cheap to read:
 * the host has it to hand.
 *
 * Never a failure: a size that cannot be read is `null`, and then nothing
 * is pruned for size.
 */
import { Context, type Effect } from "effect";

export class DatabaseSize extends Context.Service<
  DatabaseSize,
  {
    /** The database's size in bytes, or `null` if it cannot be read. */
    readonly bytes: Effect.Effect<number | null>;
  }
>()("@durablehooks/delivery/application/DatabaseSize") {}
