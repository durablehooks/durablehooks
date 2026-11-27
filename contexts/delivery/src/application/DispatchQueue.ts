/**
 * The port through which a delivery is handed to whatever will send it.
 *
 * An environment never sends a webhook itself: it records that a delivery is
 * owed and puts a message here. A dispatcher picks the message up, sends the
 * delivery, and reports the attempt back.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Context, type Effect, Schema } from "effect";
import { DeliveryId } from "../domain/DeliveryId.ts";

/** Everything a dispatcher needs to find one delivery. */
export const DispatchMessage = Schema.Struct({
  environmentId: EnvironmentId,
  deliveryId: DeliveryId,
});
export type DispatchMessage = typeof DispatchMessage.Type;

/** The messages could not be queued. The deliveries are still pending. */
export class DispatchQueueError extends Schema.TaggedError<DispatchQueueError>()(
  "DispatchQueueError",
  {
    cause: Schema.Defect(),
  },
) {}

export class DispatchQueue extends Context.Service<
  DispatchQueue,
  {
    readonly enqueue: (
      messages: ReadonlyArray<DispatchMessage>,
    ) => Effect.Effect<void, DispatchQueueError>;
  }
>()("@durablehooks/delivery/application/DispatchQueue") {}
