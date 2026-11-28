/**
 * A delivery is the obligation to send one request to one destination. A
 * request connected to three destinations has three deliveries, and each
 * succeeds or fails on its own.
 *
 * It remembers the URL it was created for, and how long its destination
 * was given to answer. Routing may change afterwards; what a delivery was
 * meant to do does not.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Schema } from "effect";
import {
  type Attempt,
  OutcomeKind,
  responseStatus,
  succeeded,
} from "./Attempt.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { RequestId } from "./RequestId.ts";

/**
 * - `pending`: no attempt has been recorded yet.
 * - `delivered`: the destination answered an attempt with a 2xx status.
 * - `failed`: an attempt was made and did not succeed.
 */
export const DeliveryStatus = Schema.Literals([
  "pending",
  "delivered",
  "failed",
]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

/**
 * How long a destination is given to answer one attempt, in whole seconds.
 * At most 30: well inside `claimLease`, which must outlast a send and its
 * report.
 */
export const TimeoutSeconds = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 30 }),
);

/** Where a delivery is to go, as the delivery context needs to know it. */
export const DeliveryTarget = Schema.Struct({
  /** The destination's name, for people. */
  destination: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  timeoutSeconds: TimeoutSeconds,
});
export type DeliveryTarget = typeof DeliveryTarget.Type;

/**
 * How long a new delivery waits before it is put on the queue a second time.
 * A message is normally picked up within a second or two, so one that is
 * still unclaimed after this long is taken to be lost.
 */
export const requeueAfter = Duration.seconds(30);

/** The longest a delivery waits between two times on the queue. */
export const maxRequeueDelay = Duration.minutes(15);

/**
 * How long a dispatcher has a delivery to itself once it claims it. It must
 * be longer than the longest a dispatcher takes to send and report, or a
 * second dispatcher can send the same delivery while the first still is.
 */
export const claimLease = Duration.seconds(90);

export class Delivery extends Schema.Class<Delivery>(
  "@durablehooks/delivery/Delivery",
)({
  id: DeliveryId,
  environmentId: EnvironmentId,
  requestId: RequestId,
  /**
   * The source its request came from, copied here so deliveries can be
   * listed and counted by source without reading their requests. `null`
   * for a delivery made before sources were recorded.
   */
  source: Schema.NullOr(Schema.String),
  destination: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  /** How long the destination was given to answer when this was created. */
  timeoutSeconds: TimeoutSeconds,
  status: DeliveryStatus,
  createdAt: Schema.DateTimeUtc,
  /** When the delivery stopped being pending. */
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
  /** How many attempts have been recorded. */
  attemptCount: Schema.Int,
  /** What kind of outcome the last attempt had, when there was one. */
  lastOutcome: Schema.NullOr(OutcomeKind),
  /** How long the last attempt took, when there was one. */
  lastDurationMillis: Schema.NullOr(Schema.Int),
  /** The status of the last attempt's response, when there was one. */
  responseStatus: Schema.NullOr(Schema.Int),
  /**
   * While pending: if the delivery is still pending at this time, it is put
   * on the queue again. `null` once it is no longer pending.
   */
  dueAt: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * A dispatcher is sending the delivery and has it to itself until this
   * time. `null` when no dispatcher has claimed it.
   */
  claimedUntil: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** A delivery just created for a request: pending, and due a check soon. */
  static create(input: {
    readonly id: DeliveryId;
    readonly environmentId: EnvironmentId;
    readonly requestId: RequestId;
    readonly source: string | null;
    readonly target: DeliveryTarget;
    readonly at: DateTime.Utc;
  }): Delivery {
    return new Delivery({
      id: input.id,
      environmentId: input.environmentId,
      requestId: input.requestId,
      source: input.source,
      destination: input.target.destination,
      url: input.target.url,
      timeoutSeconds: input.target.timeoutSeconds,
      status: "pending",
      createdAt: input.at,
      completedAt: null,
      attemptCount: 0,
      lastOutcome: null,
      lastDurationMillis: null,
      responseStatus: null,
      dueAt: DateTime.addDuration(input.at, requeueAfter),
      claimedUntil: null,
    });
  }

  get isPending(): boolean {
    return this.status === "pending";
  }

  /** Whether a dispatcher may take the delivery now. */
  isClaimable(now: DateTime.Utc): boolean {
    return (
      this.isPending &&
      (this.claimedUntil === null ||
        DateTime.isLessThanOrEqualTo(this.claimedUntil, now))
    );
  }

  /** Whether the delivery should be put on the queue again now. */
  isDue(now: DateTime.Utc): boolean {
    return (
      this.isPending &&
      this.dueAt !== null &&
      DateTime.isLessThanOrEqualTo(this.dueAt, now)
    );
  }

  /**
   * The delivery once a dispatcher has taken it: nobody else may until the
   * lease runs out, and it is not due again before then either.
   */
  claimed(now: DateTime.Utc): Delivery {
    const until = DateTime.addDuration(now, claimLease);
    return new Delivery({
      ...this,
      claimedUntil: until,
      dueAt:
        this.dueAt !== null && DateTime.isGreaterThan(this.dueAt, until)
          ? this.dueAt
          : until,
    });
  }

  /**
   * The delivery once it has been put on the queue again. The wait until
   * the next time doubles as the delivery ages, so one that stays pending
   * through a long queue backlog does not flood the queue with copies.
   */
  requeued(now: DateTime.Utc): Delivery {
    const age = DateTime.distance(this.createdAt, now);
    const wait = Duration.min(Duration.max(age, requeueAfter), maxRequeueDelay);
    return new Delivery({
      ...this,
      dueAt: DateTime.addDuration(now, wait),
    });
  }

  /** The delivery after this attempt: delivered if it succeeded, else failed. */
  afterAttempt(attempt: Attempt, at: DateTime.Utc): Delivery {
    return new Delivery({
      ...this,
      status: succeeded(attempt.outcome) ? "delivered" : "failed",
      completedAt: at,
      attemptCount: attempt.number,
      lastOutcome: attempt.outcome._tag,
      lastDurationMillis: attempt.durationMillis,
      responseStatus: responseStatus(attempt.outcome),
      dueAt: null,
      claimedUntil: null,
    });
  }
}
