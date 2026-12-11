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
 *
 * A paused environment announces nothing: what is owed is stored, pending
 * and due, and waits. `Pauses.resume` sets the wake-up again and nudges
 * the machine listening, and the sweep then sends it on. A webhook is
 * refused before it gets here, but a replay is not: it is stored, and
 * waits, like any other delivery owed while paused.
 *
 * A pause that cannot be read tells no sender either, but the wake-up is
 * still asked for: the sweep runs only when the environment is woken, and
 * it reads the pause again. Asked for in an environment that is paused
 * after all, it costs one sweep, which takes it back.
 */
import { DateTime, Effect, Option } from "effect";
import type { Delivery } from "../domain/Delivery.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { queueDeliveries } from "./queueDeliveries.ts";
import { Wakeup } from "./Wakeup.ts";

export const make = Effect.gen(function* () {
  const queue = yield* DispatchQueue;
  const listeners = yield* Listeners;
  const wakeup = yield* Wakeup;
  const pauses = yield* PauseRepository;

  return Effect.fnUntraced(function* (owed: ReadonlyArray<Delivery>) {
    if (owed.length === 0) {
      return;
    }
    // A pause that cannot be read is no reason to send: no sender is
    // told, and the deliveries are left to the sweep, which reads it
    // again. The sweep has to come, so the wake-up below is still asked.
    const pause = yield* pauses.pausedSince.pipe(
      Effect.map((since) =>
        Option.isSome(since) ? ("paused" as const) : ("open" as const),
      ),
      Effect.catch((error) =>
        Effect.logError(
          "pause not read: deliveries left to the sweep",
          error,
        ).pipe(Effect.as("unread" as const)),
      ),
    );
    if (pause === "paused") {
      return;
    }

    if (pause === "open") {
      // Only the dispatcher's go on the queue. A machine's delivery waits,
      // pending, for a machine to ask for it, which it is nudged to below.
      yield* queueDeliveries(
        queue,
        owed.filter((delivery) => delivery.isDispatched),
        "deliveries not queued: left to the sweep",
      );

      if (owed.some((delivery) => !delivery.isDispatched)) {
        // Whether a machine heard is the sweep's concern, not this one's.
        yield* listeners.nudge.pipe(
          Effect.catchCause((cause) =>
            Effect.logError("could not nudge the listener", cause),
          ),
        );
      }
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
