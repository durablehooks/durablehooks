/**
 * Puts deliveries on the dispatch queue, for the two places that do:
 * `Announce`, for the deliveries a webhook was just given or a replay just
 * reopened, and the sweep, for the ones nobody came for and the retries
 * that fell due.
 *
 * Neither may fail because the queue did. A delivery that was not queued
 * is still pending and falls due, and the sweep queues it then; so a
 * refusal is logged, and the caller is told only whether the queue took
 * them, to decide what to record and when to look again.
 */
import { Effect } from "effect";
import type { Delivery } from "../domain/Delivery.ts";
import type { DispatchQueue } from "./DispatchQueue.ts";

/** True once the queue has taken them, false if it refused. */
export const queueDeliveries = (
  queue: DispatchQueue["Service"],
  deliveries: ReadonlyArray<Delivery>,
  whenRefused: string,
): Effect.Effect<boolean> =>
  deliveries.length === 0
    ? Effect.succeed(true)
    : queue
        .enqueue(
          deliveries.map((delivery) => ({
            environmentId: delivery.environmentId,
            deliveryId: delivery.id,
          })),
        )
        .pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logError(whenRefused, error).pipe(Effect.as(false)),
          ),
        );
