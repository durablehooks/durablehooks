/**
 * Records an attempt and settles the delivery with it, or schedules its
 * retry: the one path every attempt takes, a sender's report and the
 * sweep's giving up alike, so whatever counts attempts and settled
 * deliveries sees each the same way.
 *
 * Not a service of its own: the use cases that settle a delivery each call
 * it with what they were built with.
 */
import { DateTime, type Duration, Effect, Random } from "effect";
import { Attempt, asKept } from "../domain/Attempt.ts";
import * as AttemptId from "../domain/AttemptId.ts";
import type { Delivery } from "../domain/Delivery.ts";
import { AttemptRecorded } from "../domain/DeliveryEvent.ts";
import type { DeliveryRepository } from "./DeliveryRepository.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";
import type { Wakeup } from "./Wakeup.ts";

/** What settling needs from the use case that calls it. */
export interface Settling {
  readonly repository: DeliveryRepository["Service"];
  readonly wakeup: Wakeup["Service"];
  /** The retry schedule's waits (`RetryPolicy`). */
  readonly waits: ReadonlyArray<Duration.Duration>;
}

/**
 * Settles `delivery`, which the caller has just read and found pending,
 * with the attempt described by `input`: delivered, failed, or pending
 * until its retry, when it has one left. Answers the delivery as the
 * attempt left it. It needs `SecureRandom`, for the attempt's identifier.
 */
export const settle = Effect.fnUntraced(function* (
  { repository, wakeup, waits }: Settling,
  delivery: Delivery,
  input: Omit<RecordAttemptInput, "deliveryId">,
) {
  const attempt = new Attempt({
    id: yield* AttemptId.generate,
    deliveryId: delivery.id,
    // Every attempt is counted on the delivery, replays and retries
    // included, so the next is one more: the number its job was sent with.
    number: delivery.attemptCount + 1,
    url: delivery.url,
    startedAt: input.startedAt,
    durationMillis: input.durationMillis,
    // As far as an attempt keeps it, whoever reported it: a machine's
    // report over the relay is what its client chose to send.
    outcome: asKept(input.outcome),
  });
  const now = yield* DateTime.now;
  // `Random` is the fiber's, so a test can fix the jitter.
  const draw = yield* Random.next;
  const settled = delivery.afterAttempt(attempt, now, { waits, draw });
  yield* repository.recordAttempt(settled, attempt, now, [
    AttemptRecorded.of(settled, attempt, now),
  ]);
  if (settled.isPending) {
    // Its retry is due at `readyAt`, which is its `dueAt`: the sweep then
    // queues it, as it does any pending delivery that fell due.
    yield* wakeup.noLaterThan(settled.readyAt);
  }
  return settled;
});
