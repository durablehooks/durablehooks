/**
 * What a sender reports after trying to send a delivery, as
 * `Deliveries.recordAttempt` takes it. Its own module, beside the job it
 * answers, for the hosts that decode one off the wire.
 */
import { Schema } from "effect";
import { ClaimId } from "../domain/ClaimId.ts";
import { AttemptOutcome, DurationMillis } from "../domain/Attempt.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";

export const RecordAttemptInput = Schema.Struct({
  deliveryId: DeliveryId,
  /** Absent only for senders or environments predating claim tracking. */
  claimId: Schema.optional(ClaimId),
  startedAt: Schema.DateTimeUtc,
  durationMillis: DurationMillis,
  outcome: AttemptOutcome,
});
export type RecordAttemptInput = typeof RecordAttemptInput.Type;
