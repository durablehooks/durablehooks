/**
 * The port through which pruning asks to be woken when what is stored
 * next ages out (`Pruning`).
 *
 * Nothing in an environment runs unless something calls it, and a request
 * is to be pruned when it ages out whether or not anything else happens
 * then. The host keeps one wake-up per asker and sets the object's one
 * alarm to the earliest; this is retention's. It is a port of its own, not
 * the sweep's `Wakeup`, so that pausing, which takes the sweep's back,
 * leaves it: a pause stops sending, not forgetting.
 */
import { Context, type DateTime, type Effect } from "effect";

export class RetentionWakeup extends Context.Service<
  RetentionWakeup,
  {
    /**
     * Makes sure pruning is woken at this time or before. A wake-up
     * already set for an earlier time is left as it is, touching no
     * storage, so it can follow every webhook.
     */
    readonly noLaterThan: (time: DateTime.Utc) => Effect.Effect<void>;
  }
>()("@durablehooks/delivery/application/RetentionWakeup") {}
