/**
 * The port to the limits an environment was last told (`Limits`): one
 * value, replaced whole each time it is told, kept in the environment's
 * own storage so it outlives the host forgetting everything else. Until
 * it is first told, it is `Limits.none`: refuse nothing, and keep history
 * as the deployment does.
 *
 * Every webhook reads it, so an implementation may keep what it last read
 * or wrote: nothing but `save` changes it.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, Schema } from "effect";
import type { Limits } from "../domain/Limits.ts";

export const Decision = Schema.Struct({
  at: Schema.Int,
  revision: Schema.optionalKey(Schema.Int),
  periodStart: Schema.optionalKey(Schema.Int),
});
export type Decision = typeof Decision.Type;

export class LimitsRepository extends Context.Service<
  LimitsRepository,
  {
    /** The limits last saved, or `Limits.none` when none ever were. */
    readonly current: Effect.Effect<Limits, PersistenceError>;

    /** Replaces the limits with these. */
    readonly decision: Effect.Effect<Decision | null, PersistenceError>;
    readonly save: (
      limits: Limits,
      decision: Decision,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/LimitsRepository") {}
