/**
 * A delivery is the obligation to send one request to one destination. A
 * request connected to three destinations has three deliveries, and each
 * succeeds or fails on its own.
 *
 * It remembers the URL it was created for, how long its destination was
 * given to answer, and who sends it. Routing may change afterwards; what a
 * delivery was meant to do does not.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Effect, Schema } from "effect";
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

/**
 * Who sends a delivery:
 *
 * - `dispatch`: the dispatcher Worker, told of it by the dispatch queue.
 * - `listen`: a machine running `dh listen`, which asks the environment for
 *   it over its socket. Such a delivery is never put on the queue, and
 *   waits for a machine for up to `maxWaitForMachine`.
 */
export const DeliveryVia = Schema.Literals(["dispatch", "listen"]);
export type DeliveryVia = typeof DeliveryVia.Type;

/** Where a delivery is to go, as the delivery context needs to know it. */
export const DeliveryTarget = Schema.Struct({
  /** The destination's name, for people. */
  destination: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  timeoutSeconds: TimeoutSeconds,
  via: DeliveryVia,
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

/**
 * How long a delivery that goes `via: "listen"` waits for a machine to take
 * it, from when it was created. The common gap is seconds: `dh listen`
 * restarted, a laptop waking. A delivery nobody has taken by then fails, so
 * a weekend of webhooks does not pour into a laptop on Monday, and the
 * sweep is not left carrying deliveries nobody will take.
 */
export const maxWaitForMachine = Duration.hours(1);

/** The reason recorded on the attempt of a delivery no machine took. */
export const noMachineListening = "No machine was listening.";

/**
 * What the sweep is to do with a pending delivery that has fallen due.
 *
 * - `Requeue`: put it on the dispatch queue again.
 * - `WaitForMachine`: nobody can take it yet. Leave it alone until `until`.
 * - `GiveUp`: no machine took it in time. Fail it as `Unreachable`.
 */
export type WhenDue =
  | { readonly _tag: "Requeue" }
  | { readonly _tag: "WaitForMachine"; readonly until: DateTime.Utc }
  | { readonly _tag: "GiveUp" };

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
  /**
   * Who sends it, fixed when it was created. Every delivery made before
   * there was a choice went through the dispatcher, which the constructor
   * fills in when it is not given.
   */
  via: DeliveryVia.pipe(
    Schema.withConstructorDefault(Effect.succeed("dispatch" as const)),
  ),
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
      via: input.target.via,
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

  /** Whether the dispatcher Worker sends it, as opposed to a machine. */
  get isDispatched(): boolean {
    return this.via === "dispatch";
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
   * What the sweep is to do with the delivery, now that it is due. One the
   * dispatcher sends goes on the queue again. One a machine sends waits
   * for a machine until `maxWaitForMachine` after it was created, and is
   * then given up.
   */
  whenDue(now: DateTime.Utc): WhenDue {
    if (this.isDispatched) {
      return { _tag: "Requeue" };
    }
    const until = DateTime.addDuration(this.createdAt, maxWaitForMachine);
    if (DateTime.isLessThanOrEqualTo(until, now)) {
      return { _tag: "GiveUp" };
    }
    // No machine can take it yet, and nothing the sweep does would change
    // that, so it is not due again until it is to be given up. A machine
    // that connects asks for it without regard to `dueAt`.
    return { _tag: "WaitForMachine", until };
  }

  /** The delivery left to wait for a machine, not due again until `until`. */
  waitingForMachine(until: DateTime.Utc): Delivery {
    return new Delivery({ ...this, dueAt: until });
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
