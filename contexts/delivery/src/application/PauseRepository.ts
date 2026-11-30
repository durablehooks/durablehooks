/**
 * The port to whether an environment is paused, and since when.
 *
 * A paused environment accepts no webhook and sends nothing, while what it
 * already holds can still be read. Why it was paused is not this context's
 * concern: whoever hosts the environment decides that, and this context
 * only honours it, in `Requests.receive` and in every path of `Deliveries`
 * that hands a delivery out or wakes for one. It is kept in the
 * environment's own storage, so it is decided in one place and survives
 * the host forgetting everything else.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";

export class PauseRepository extends Context.Service<
  PauseRepository,
  {
    /** When the environment was paused, or `None` when it is not. */
    readonly pausedSince: Effect.Effect<
      Option.Option<DateTime.Utc>,
      PersistenceError
    >;

    /**
     * Pauses the environment from `at`, unless it is paused already, and
     * answers since when it is paused: an environment paused twice keeps
     * the first time.
     */
    readonly pause: (
      at: DateTime.Utc,
    ) => Effect.Effect<DateTime.Utc, PersistenceError>;

    /** Ends the pause. Ending one that is not paused does nothing. */
    readonly resume: Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/PauseRepository") {}
