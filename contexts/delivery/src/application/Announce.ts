/**
 * Tells whoever sends deliveries that they are owed, once they are stored:
 * the dispatcher's go on the queue, the machine listening is nudged for a
 * machine's, and the environment asks to be woken when the first falls due.
 *
 * A webhook received, a delivery replayed and a request replayed all end
 * this way, so it is written once. None of it may fail the caller: what was
 * owed is already stored. A queue that refuses, or a nudge that goes
 * nowhere, leaves the deliveries pending, and the sweep sends them on when
 * they fall due.
 */
import { DateTime, Effect } from "effect";
import type { Delivery } from "../domain/Delivery.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { Listeners } from "./Listeners.ts";
import { Wakeup } from "./Wakeup.ts";

export const make = Effect.gen(function* () {
  const queue = yield* DispatchQueue;
  const listeners = yield* Listeners;
  const wakeup = yield* Wakeup;

  return Effect.fnUntraced(function* (owed: ReadonlyArray<Delivery>) {
    // Only the dispatcher's go on the queue. A machine's delivery waits,
    // pending, for a machine to ask for it, which it is nudged to below.
    const dispatched = owed.filter((delivery) => delivery.isDispatched);
    if (dispatched.length > 0) {
      yield* queue
        .enqueue(
          dispatched.map((delivery) => ({
            environmentId: delivery.environmentId,
            deliveryId: delivery.id,
          })),
        )
        .pipe(
          Effect.catch((error) =>
            Effect.logError("deliveries not queued: left to the sweep", error),
          ),
        );
    }

    if (owed.some((delivery) => !delivery.isDispatched)) {
      // Whether a machine heard is the sweep's concern, not this one's.
      yield* listeners.nudge.pipe(
        Effect.catchCause((cause) =>
          Effect.logError("could not nudge the listener", cause),
        ),
      );
    }

    const due = owed.flatMap((delivery) =>
      delivery.dueAt === null ? [] : [delivery.dueAt],
    );
    const [first, ...rest] = due;
    if (first !== undefined) {
      yield* wakeup.noLaterThan(
        rest.reduce((earliest, at) => DateTime.min(earliest, at), first),
      );
    }
  });
});
