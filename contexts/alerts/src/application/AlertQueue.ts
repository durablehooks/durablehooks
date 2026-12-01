/**
 * The port an environment hands its alerts off on: a queue, which the
 * alerter Worker takes them from and sends. The environment only records
 * and hands off; it never sends an alert itself, and a hand-off that fails
 * never fails what caused it (`Alerts`).
 */
import { Context, type Effect, Schema } from "effect";
import type { AlertMessage } from "../domain/Alert.ts";

/** The queue did not take the alerts. */
export class AlertQueueError extends Schema.TaggedError<AlertQueueError>()(
  "AlertQueueError",
  { cause: Schema.Defect() },
) {}

export class AlertQueue extends Context.Service<
  AlertQueue,
  {
    readonly send: (
      messages: ReadonlyArray<AlertMessage>,
    ) => Effect.Effect<void, AlertQueueError>;
  }
>()("@durablehooks/alerts/application/AlertQueue") {}
