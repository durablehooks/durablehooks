/**
 * The port alerts ask to be woken through, when a destination's window is
 * over and issues held in it are to be told (`RateRule.ts`). The
 * environment object keeps it on its one alarm, as a time of its own.
 */
import { Context, type DateTime, type Effect } from "effect";

export class AlertsWakeup extends Context.Service<
  AlertsWakeup,
  {
    /** Wakes `Alerts.due` no later than `time`. */
    readonly noLaterThan: (time: DateTime.Utc) => Effect.Effect<void>;
  }
>()("@durablehooks/alerts/application/AlertsWakeup") {}
