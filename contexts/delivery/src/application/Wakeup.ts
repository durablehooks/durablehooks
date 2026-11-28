/**
 * The port through which an environment asks to be woken later.
 *
 * Nothing in an environment runs unless something calls it. A delivery that
 * is still pending when it falls due has, by definition, nobody about to
 * call on its behalf, so the environment asks its host for a call at that
 * time and runs `Deliveries.sweep` when the call comes.
 *
 * An environment has one wake-up, not one per delivery: it is always the
 * earliest time anything asked for.
 */
import { Context, type DateTime, type Effect } from "effect";

export class Wakeup extends Context.Service<
  Wakeup,
  {
    /**
     * Makes sure the environment is woken at this time or before. A wake-up
     * already set for an earlier time is left as it is.
     */
    readonly noLaterThan: (time: DateTime.Utc) => Effect.Effect<void>;

    /**
     * Takes back whatever wake-up is set, for an environment that has
     * nothing to wake for: one that is paused.
     */
    readonly cancel: Effect.Effect<void>;
  }
>()("@durablehooks/delivery/application/Wakeup") {}
