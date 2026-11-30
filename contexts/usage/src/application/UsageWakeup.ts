/**
 * The port through which metering asks to be woken later, to report.
 *
 * Nothing in an environment runs unless something calls it, and a count
 * is to be reported within the flush interval whether or not anything else
 * happens. The host keeps one wake-up per asker and sets the object's one
 * alarm to the earliest; this is metering's. It is a port of its own, not
 * the delivery context's `Wakeup`, because contexts never import each
 * other.
 */
import { Context, type DateTime, type Effect } from "effect";

export class UsageWakeup extends Context.Service<
  UsageWakeup,
  {
    /**
     * Makes sure metering is woken at this time or before. A wake-up
     * already set for an earlier time is left as it is.
     */
    readonly noLaterThan: (time: DateTime.Utc) => Effect.Effect<void>;
  }
>()("@durablehooks/usage/application/UsageWakeup") {}
