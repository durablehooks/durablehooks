/**
 * Records an attempt and settles the delivery with it, or schedules its
 * retry: the one path every attempt takes, a sender's report and the
 * sweep's giving up alike, so whatever counts attempts and settled
 * deliveries sees each the same way.
 *
 * It is also where an attempt opens, counts in and resolves its
 * destination's issues (`IssueStep.ts`): what it does to them is decided
 * from the destination's live issues, read just before, and stored in the
 * attempt's own transaction, then told to the issues' listener.
 *
 * Not a service of its own: the use cases that settle a delivery each call
 * it with what they were built with.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { DateTime, type Duration, Effect, Option, Random } from "effect";
import { Attempt, asKept, succeeded } from "../domain/Attempt.ts";
import * as AttemptId from "../domain/AttemptId.ts";
import { AttemptRecorded } from "../domain/DeliveryEvent.ts";
import * as IssueId from "../domain/IssueId.ts";
import * as IssueStep from "../domain/IssueStep.ts";
import * as RetrySchedule from "../domain/RetrySchedule.ts";
import type { DeliveryRepository, WithClaim } from "./DeliveryRepository.ts";
import type { IssueListener } from "./IssueListener.ts";
import type { IssueRepository } from "./IssueRepository.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";
import type { Wakeup } from "./Wakeup.ts";

/** What settling needs from the use case that calls it. */
export interface Settling {
  readonly repository: DeliveryRepository["Service"];
  readonly wakeup: Wakeup["Service"];
  /** The retry schedule's waits (`RetryPolicy`). */
  readonly waits: ReadonlyArray<Duration.Duration>;
  /**
   * How many retries routing gives the destination of this name now
   * (`Destinations`), or `undefined` for the schedule's. Asked only when
   * a failed attempt's retry is decided. Absent: the schedule's, for a
   * caller that settles only deliveries never retried.
   */
  readonly retriesOf?:
    | ((
        destination: string,
        generation: WithClaim["delivery"]["endpointGeneration"],
      ) => Effect.Effect<number | undefined, PersistenceError>)
    | undefined;
  readonly issues: IssueRepository["Service"];
  readonly listener: IssueListener["Service"];
  /** Whether the environment is paused: then no issue is opened. */
  readonly paused: boolean;
}

/**
 * Settles `delivery`, which the caller has just read and found pending,
 * with the attempt described by `input`: delivered, failed, or pending
 * until its retry, when it has one left. Answers the delivery as the
 * attempt left it, or None if a competing write won. It needs `SecureRandom`, for the attempt's identifier
 * and an issue's.
 */
export const settle = Effect.fnUntraced(function* (
  { repository, wakeup, waits, retriesOf, issues, listener, paused }: Settling,
  before: WithClaim,
  input: Omit<RecordAttemptInput, "deliveryId">,
) {
  const { delivery } = before;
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
  // A destination's own number of retries, as routing has it now, as a
  // delivery's URL and timeout follow routing at each hand-out.
  const destinationWaits =
    retriesOf !== undefined &&
    delivery.isDispatched &&
    !succeeded(attempt.outcome)
      ? RetrySchedule.forDestination(
          waits,
          yield* retriesOf(delivery.destination, delivery.endpointGeneration),
        )
      : waits;
  const settled = delivery.afterAttempt(attempt, now, {
    waits: destinationWaits,
    draw,
  });
  // Nothing outside the environment is waited on between this read and
  // the write, so no other call changes the destination's issues between.
  const step = IssueStep.afterAttempt({
    live: yield* issues.liveOf(delivery.destination, delivery.id),
    delivery,
    attempt,
    at: now,
    newId: yield* IssueId.generate,
    paused,
  });
  const stored = yield* repository.recordAttempt(
    before,
    settled,
    attempt,
    now,
    [AttemptRecorded.of(settled, attempt, now)],
    step,
  );
  if (!stored) return Option.none();
  if (step.events.length > 0) {
    yield* listener.heard(step.events);
  }
  if (settled.isPending) {
    // Its retry is due at `readyAt`, which is its `dueAt`: the sweep then
    // queues it, as it does any pending delivery that fell due.
    yield* wakeup.noLaterThan(settled.readyAt);
  }
  return Option.some(settled);
});
