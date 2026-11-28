/**
 * Records an attempt and settles the delivery with it: the one path every
 * attempt takes, a sender's report and the sweep's giving up alike, so
 * whatever counts attempts and settled deliveries sees each the same way.
 *
 * Not a service of its own: the use cases that settle a delivery each call
 * it with the repository they were built with.
 */
import { DateTime, Effect } from "effect";
import { Attempt } from "../domain/Attempt.ts";
import * as AttemptId from "../domain/AttemptId.ts";
import type { Delivery } from "../domain/Delivery.ts";
import { AttemptRecorded } from "../domain/DeliveryEvent.ts";
import type { DeliveryRepository } from "./DeliveryRepository.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";

/**
 * Settles `delivery`, which the caller has just read and found pending,
 * with the attempt described by `input`. Answers the delivery settled. It
 * needs `SecureRandom`, for the attempt's identifier.
 */
export const settle = Effect.fnUntraced(function* (
  repository: DeliveryRepository["Service"],
  delivery: Delivery,
  input: Omit<RecordAttemptInput, "deliveryId">,
) {
  const attempt = new Attempt({
    id: yield* AttemptId.generate,
    deliveryId: delivery.id,
    // Every attempt is counted on the delivery, so the next is one more.
    number: delivery.attemptCount + 1,
    startedAt: input.startedAt,
    durationMillis: input.durationMillis,
    outcome: input.outcome,
  });
  const now = yield* DateTime.now;
  const settled = delivery.afterAttempt(attempt, now);
  yield* repository.recordAttempt(settled, attempt, [
    AttemptRecorded.of(settled, attempt, now),
  ]);
  return settled;
});
