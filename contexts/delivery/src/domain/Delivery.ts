/**
 * A delivery is the obligation to send one request to one destination. A
 * request connected to three destinations has three deliveries, and each
 * succeeds or fails on its own.
 *
 * It is the fixed unit: one per request and destination, for good. It may
 * be attempted many times, by retries and by replays, and every attempt is
 * one of its own. A replay never makes a copy of it.
 *
 * Who sends it is fixed when it is created. Where it goes is not: each
 * attempt goes where its destination points when the attempt is handed out
 * (`retargeted`), so a destination given a new URL or timeout reaches the
 * deliveries still owed to it. Each attempt records the URL it went to.
 *
 * A delivery the dispatcher sends is tried again when an attempt fails, on
 * the waits of `RetrySchedule` (as many as its destination says, when it
 * says), each lengthened to what the answer's `Retry-After` asked when that
 * is longer (`RetryAfter`), and fails only once they are used up. While
 * it waits it is pending, with attempts behind it and a `readyAt` ahead of
 * it, and nobody may send it before then. One a machine sends is never
 * retried: its one attempt settles it.
 */
import { EndpointGeneration } from "@durablehooks/kernel/EndpointGeneration";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Effect, Option, Schema } from "effect";
import {
  type Attempt,
  DurationMillis,
  OutcomeKind,
  ResponseStatus,
  responseStatus,
  succeeded,
} from "./Attempt.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { RequestId } from "./RequestId.ts";
import * as RetryAfter from "./RetryAfter.ts";
import * as RetrySchedule from "./RetrySchedule.ts";

/**
 * - `pending`: still owed an attempt. Either none has been made, or the
 *   last one failed and another is scheduled (`readyAt`).
 * - `delivered`: the destination answered an attempt with a 2xx status.
 * - `failed`: the last attempt did not succeed, and no other will be made.
 * - `cancelled`: a person stopped it while it was pending and nobody held
 *   it. Neither delivered nor failed: nothing more is sent unless it is
 *   replayed. It may have no attempt at all.
 */
export const DeliveryStatus = Schema.Literals([
  "pending",
  "delivered",
  "failed",
  "cancelled",
]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

/**
 * The longest a destination is given to answer one attempt, in seconds:
 * well inside `claimLease`, which must outlast a send and its report.
 */
export const maxTimeoutSeconds = 30;

/** How long a destination is given to answer one attempt, in whole seconds. */
export const TimeoutSeconds = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: maxTimeoutSeconds }),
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

/**
 * Where a delivery is to go, as the delivery context needs to know it: what
 * routing has for its destination at the time it is asked.
 */
export const DeliveryTarget = Schema.Struct({
  /** The destination's name, for people. */
  destination: Schema.NonEmptyString,
  /** Routing snapshot that first authorized a queued transformation. */
  queuedVersion: Schema.optional(Schema.Int),
  queuedSubscribers: Schema.optional(Schema.Array(Schema.String)),
  endpointGeneration: Schema.optional(EndpointGeneration),
  url: Schema.NonEmptyString,
  timeoutSeconds: TimeoutSeconds,
  via: DeliveryVia,
  /**
   * How many retries its destination has, when routing says
   * (`destinations.<name>.retries`). Absent: the schedule's. Read when a
   * failed attempt's wait is decided. Subscribers keep a fallback for retirement.
   */
  retries: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
});
export type DeliveryTarget = typeof DeliveryTarget.Type;

/**
 * How long a delivery that is ready waits before it is put on the queue a
 * second time. A message is normally picked up within a second or two, so
 * one that is still unclaimed after this long is taken to be lost.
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
 * it, from when it was last ready: when it was created, or last replayed.
 * The common gap is seconds: `dh listen` restarted, a laptop waking. A
 * delivery nobody has taken by then fails, so a weekend of webhooks does not
 * pour into a laptop on Monday, and the sweep is not left carrying
 * deliveries nobody will take.
 */
export const maxWaitForMachine = Duration.hours(1);

/**
 * The reason recorded on the attempt of a delivery no machine took, when
 * none was listening at the end.
 */
export const noMachineListening = "No machine was listening.";

/**
 * The reason recorded on the attempt of a delivery no machine took, when
 * one was listening at the end: it was told, and did not ask for it.
 */
export const machineDidNotTake =
  "A machine was listening, and did not take it in time.";

/** How the reason of an attempt the dispatcher refused to make begins. */
export const notSentPrefix = "Not sent: ";

/**
 * The reason recorded on an attempt the dispatcher refused to make, its
 * destination's URL being one the deployment does not send to (`why`):
 * nothing was sent. It says how to put it right, which differs by where
 * the delivery stands: a delivery's URL follows routing at each hand-out,
 * so a pending one's next retry goes where routing points then, and one
 * whose retries are used up goes there only when it is replayed.
 */
export const notSent = (why: string): string =>
  `${notSentPrefix}${why} Change the destination's url and apply routing: the next retry goes where routing points then, and a delivery that has failed goes there when it is replayed.`;

/**
 * Whether an attempt was recorded without anything being sent, rather
 * than made by a sender: the sweep giving up a delivery no machine took
 * (`whenDue`'s `GiveUp`), or the dispatcher refusing a destination's URL
 * (`notSent`). It is recorded as an attempt, so the delivery reads as
 * every failed one does, but whatever counts what was sent must not count
 * it. Told apart by what only those record: unreachable in no time at
 * all, for the sweep's own reasons on a machine's delivery, or with the
 * dispatcher's refusal on one it sends.
 */
export const sentNothing = (delivery: Delivery, attempt: Attempt): boolean =>
  attempt.durationMillis === 0 &&
  attempt.outcome._tag === "Unreachable" &&
  (delivery.isDispatched
    ? attempt.outcome.reason.startsWith(notSentPrefix)
    : attempt.outcome.reason === noMachineListening ||
      attempt.outcome.reason === machineDidNotTake);

/**
 * What the sweep is to do with a pending delivery that has fallen due.
 *
 * - `Requeue`: put it on the dispatch queue again.
 * - `WaitForMachine`: nobody is listening. Leave it alone until `until`,
 *   the end of its wait.
 * - `OfferedToMachine`: a machine is listening and has been told there is
 *   work. Look at it again at `until`, should it still be pending.
 * - `GiveUp`: no machine took it in time. Fail it as `Unreachable`, for
 *   `reason`.
 */
export type WhenDue =
  | { readonly _tag: "Requeue" }
  | { readonly _tag: "WaitForMachine"; readonly until: DateTime.Utc }
  | { readonly _tag: "OfferedToMachine"; readonly until: DateTime.Utc }
  | { readonly _tag: "GiveUp"; readonly reason: string };

/**
 * What replaying a delivery by hand comes to.
 *
 * - `Reopened`: it was settled, or waiting for a retry. It is pending again
 *   as `delivery`, ready now, at the start of its schedule.
 * - `Owed`: it is already pending and ready, and nobody holds it. Nothing
 *   about it changes; its sender may be told of it again.
 * - `Sending`: someone is sending it right now. It is left exactly as it is.
 */
export type Replay =
  | { readonly _tag: "Reopened"; readonly delivery: Delivery }
  | { readonly _tag: "Owed" }
  | { readonly _tag: "Sending" };

/**
 * What cancelling a delivery by hand comes to.
 *
 * - `Cancelled`: it was pending and nobody held it. It is `delivery` now:
 *   settled, with nothing scheduled or claimed. A claim that had lapsed
 *   goes with it, so a sender that reports late for it is not listened
 *   to (`Deliveries.recordAttempt`).
 * - `Sending`: someone holds it right now. It is left exactly as it is.
 * - `Settled`: it is delivered, failed or cancelled already. Left as it is.
 */
export type Cancel =
  | { readonly _tag: "Cancelled"; readonly delivery: Delivery }
  | { readonly _tag: "Sending" }
  | { readonly _tag: "Settled" };

/**
 * How long a pending delivery is left before it is looked at again: as
 * long as it has been ready and unsent, at least `requeueAfter` and at most
 * `maxRequeueDelay`. Doubling as it waits, so one that stays pending does
 * not call on its sender again and again. Counted from `readyAt`, so a
 * retry whose message is lost is looked at again 30 seconds after it was
 * due, however old the delivery is.
 */
const nextLookAfter = (
  readyAt: DateTime.Utc,
  now: DateTime.Utc,
): Duration.Duration =>
  Duration.min(
    Duration.max(DateTime.distance(readyAt, now), requeueAfter),
    maxRequeueDelay,
  );

/**
/**
 * What a failed attempt is retried with: the waits of its destination's
 * schedule (`RetrySchedule.forDestination`), and a number in [0, 1) drawn
 * for the jitter of the next one.
 */
export interface Retry {
  readonly waits: ReadonlyArray<Duration.Duration>;
  readonly draw: number;
}

/**
 * What holds between a delivery's fields whatever has happened to it, so a
 * delivery that could not have come about is refused wherever one is made
 * or read.
 *
 * A pending one has a time to be looked at again, not before it is ready,
 * and no time it settled. It may have attempts behind it: a retry is
 * pending after a failed attempt, and a replay reopens a settled delivery
 * with its attempts kept. A settled one has an attempt, a time it settled,
 * and nothing left scheduled or claimed; only a cancelled one may never
 * have been tried. Either way, every retry scheduled
 * since it was last opened followed an attempt, so there are never more
 * retries than attempts.
 */
const lifecycle = Schema.makeFilter(
  (delivery: {
    readonly status: DeliveryStatus;
    readonly completedAt: DateTime.Utc | null;
    readonly readyAt: DateTime.Utc;
    readonly attemptCount: number;
    readonly retries: number;
    readonly dueAt: DateTime.Utc | null;
    readonly claimedUntil: DateTime.Utc | null;
  }) => {
    if (delivery.retries > delivery.attemptCount) {
      return "a delivery has had an attempt before each retry";
    }
    if (delivery.status === "pending") {
      if (delivery.dueAt === null) return "a pending delivery has a dueAt";
      if (DateTime.isLessThan(delivery.dueAt, delivery.readyAt)) {
        return "a pending delivery is not due before it is ready";
      }
      if (delivery.completedAt !== null) {
        return "a pending delivery has no completedAt";
      }
      return undefined;
    }
    if (delivery.completedAt === null) {
      return "a settled delivery has a completedAt";
    }
    if (delivery.status !== "cancelled" && delivery.attemptCount < 1) {
      return "a delivered or failed delivery has had an attempt";
    }
    if (delivery.dueAt !== null) return "a settled delivery has no dueAt";
    if (delivery.claimedUntil !== null) {
      return "a settled delivery is not claimed";
    }
    return undefined;
  },
  { expected: "a delivery in a state it can be in" },
);

export class Delivery extends Schema.Class<Delivery>(
  "@durablehooks/delivery/Delivery",
)(
  Schema.Struct({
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
    queuedVersion: Schema.optionalKey(Schema.Int),
    queuedSubscribers: Schema.optionalKey(Schema.Array(Schema.String)),
    endpointGeneration: Schema.optionalKey(EndpointGeneration),
    /** The subscriber's last explicit limit if its routing has since gone. */
    endpointRetryLimit: DeliveryTarget.fields.retries,
    /**
     * Where its next attempt goes: its destination's URL when it was
     * created, or when it was last handed out, if routing had changed it by
     * then.
     */
    url: Schema.NonEmptyString,
    /** How long its destination is given to answer, kept as `url` is. */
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
    /**
     * When its next attempt may be made: when it was created or replayed,
     * or the end of the wait after a failed attempt that will be retried.
     * Nobody may claim it before then.
     */
    readyAt: Schema.DateTimeUtc,
    /** How many attempts have been recorded. */
    attemptCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    /**
     * How many automatic retries have been scheduled since it was last
     * opened (0 when created): the place in `RetrySchedule` it has reached.
     * Not `attemptCount`, which counts every attempt ever made.
     */
    retries: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    /** What kind of outcome the last attempt had, when there was one. */
    lastOutcome: Schema.NullOr(OutcomeKind),
    /** How long the last attempt took, when there was one. */
    lastDurationMillis: Schema.NullOr(DurationMillis),
    /** The status of the last attempt's response, when there was one. */
    responseStatus: Schema.NullOr(ResponseStatus),
    /**
     * While pending: if the delivery is still pending at this time, the
     * sweep looks at it again (puts it on the queue again, or tells a
     * machine). Never before `readyAt`: while one the dispatcher sends
     * waits for a retry the two are equal. `null` once it is no longer
     * pending.
     */
    dueAt: Schema.NullOr(Schema.DateTimeUtc),
    /**
     * A dispatcher, or a machine, is sending the delivery and has it to
     * itself until this time. `null` when nobody has claimed it.
     */
    claimedUntil: Schema.NullOr(Schema.DateTimeUtc),
  }).check(lifecycle),
) {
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
      ...(input.target.queuedSubscribers === undefined
        ? {}
        : { queuedSubscribers: input.target.queuedSubscribers }),
      ...(input.target.queuedVersion === undefined
        ? {}
        : { queuedVersion: input.target.queuedVersion }),
      ...(input.target.endpointGeneration === undefined
        ? {}
        : { endpointGeneration: input.target.endpointGeneration }),
      ...(input.source?.startsWith("@") && input.target.retries !== undefined
        ? { endpointRetryLimit: input.target.retries }
        : {}),
      url: input.target.url,
      timeoutSeconds: input.target.timeoutSeconds,
      via: input.target.via,
      status: "pending",
      createdAt: input.at,
      completedAt: null,
      readyAt: input.at,
      attemptCount: 0,
      retries: 0,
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

  /**
   * Whether a dispatcher, or a machine, may take the delivery now: it is
   * pending, its wait is over, and nobody holds it. A queue message that
   * arrives during a wait (a duplicate, or one queued again) finds nothing
   * to do, so a retry is never sent early.
   */
  isClaimable(now: DateTime.Utc): boolean {
    return (
      this.isPending &&
      DateTime.isLessThanOrEqualTo(this.readyAt, now) &&
      (this.claimedUntil === null ||
        DateTime.isLessThanOrEqualTo(this.claimedUntil, now))
    );
  }

  /**
   * Whether the sweep is to look at the delivery now: it is pending and its
   * `dueAt` has passed. The sweep's query finds these; this is the rule it
   * checks each one it is given against.
   */
  isDue(now: DateTime.Utc): boolean {
    return (
      this.isPending &&
      this.dueAt !== null &&
      DateTime.isLessThanOrEqualTo(this.dueAt, now)
    );
  }

  /**
   * Whether a machine that asks for work may be given the delivery now: it
   * is pending, a machine's to send, held by nobody, and has not waited out
   * `maxWaitForMachine`. One past its wait is the sweep's to give up, even
   * in the moments before the sweep comes for it.
   */
  isTakeable(now: DateTime.Utc): boolean {
    return (
      !this.isDispatched &&
      this.isClaimable(now) &&
      DateTime.isLessThan(now, this.waitEndsAt)
    );
  }

  /**
   * When a delivery for a machine stops waiting for one: `maxWaitForMachine`
   * after it was last ready, when it was created or replayed, or its
   * environment was resumed after a pause (`resumed`). A machine's delivery
   * is never retried, so nothing else moves its `readyAt`.
   */
  get waitEndsAt(): DateTime.Utc {
    return DateTime.addDuration(this.readyAt, maxWaitForMachine);
  }

  /**
   * What the sweep is to do with the delivery, now that it is due.
   * `machineListening` is whether a machine was there to be told of work
   * just now; it matters only for a delivery a machine sends.
   *
   * One the dispatcher sends goes on the queue again. One a machine sends
   * waits for a machine until `maxWaitForMachine` after it was ready, and
   * is then given up. While it waits, it is looked at again as a requeued
   * delivery is if a machine is listening (and was told), and not before
   * the end of its wait if none is: nothing the sweep could do would change
   * that, and a machine that connects asks for it without regard to
   * `dueAt`.
   */
  whenDue(now: DateTime.Utc, machineListening: boolean): WhenDue {
    if (this.isDispatched) {
      return { _tag: "Requeue" };
    }
    const end = this.waitEndsAt;
    if (DateTime.isLessThanOrEqualTo(end, now)) {
      return {
        _tag: "GiveUp",
        reason: machineListening ? machineDidNotTake : noMachineListening,
      };
    }
    if (!machineListening) {
      return { _tag: "WaitForMachine", until: end };
    }
    return {
      _tag: "OfferedToMachine",
      until: DateTime.min(
        DateTime.addDuration(now, nextLookAfter(this.readyAt, now)),
        end,
      ),
    };
  }

  /**
   * Refresh the URL, timeout and subscriber retry limit at hand-out.
   * The sender and the subscriber identity stay fixed.
   */
  retargeted(target: {
    readonly url: string;
    readonly timeoutSeconds: number;
    readonly retries?: number;
  }): Delivery {
    const { endpointRetryLimit: _, ...previous }: Delivery = this;
    return new Delivery({
      ...previous,
      ...(this.source?.startsWith("@") && target.retries !== undefined
        ? { endpointRetryLimit: target.retries }
        : {}),
      url: target.url,
      timeoutSeconds: target.timeoutSeconds,
    });
  }

  /**
   * What replaying it by hand at `now` comes to (`Replay`). A replay is
   * another attempt at this same delivery, whatever its status: one that
   * failed, one that was delivered, and one waiting for a retry, which is
   * brought forward. The last attempt's outcome stays on it until the next
   * attempt replaces it.
   */
  replay(now: DateTime.Utc): Replay {
    if (
      this.isPending &&
      this.claimedUntil !== null &&
      DateTime.isGreaterThan(this.claimedUntil, now)
    ) {
      return { _tag: "Sending" };
    }
    if (this.isClaimable(now)) {
      return { _tag: "Owed" };
    }
    return { _tag: "Reopened", delivery: this.replayed(now) };
  }

  /**
   * What cancelling it by hand at `now` comes to (`Cancel`). Only a pending
   * delivery nobody holds now is cancelled: one being sent is left to the
   * attempt under way, which settles it, and one settled already stays as
   * it is. It works the same whether or not its environment is paused.
   */
  cancel(now: DateTime.Utc): Cancel {
    if (!this.isPending) {
      return { _tag: "Settled" };
    }
    if (
      this.claimedUntil !== null &&
      DateTime.isGreaterThan(this.claimedUntil, now)
    ) {
      return { _tag: "Sending" };
    }
    return { _tag: "Cancelled", delivery: this.cancelled(now) };
  }

  /**
   * The delivery stopped by a person at `now`: settled, as neither
   * delivered nor failed, with nothing scheduled or claimed. Its attempts
   * and the last one's outcome stay as they were.
   */
  cancelled(now: DateTime.Utc): Delivery {
    return new Delivery({
      ...this,
      status: "cancelled",
      completedAt: now,
      dueAt: null,
      claimedUntil: null,
    });
  }

  /**
   * The delivery reopened by a replay: pending, ready now, at the start of
   * its retry schedule, and due a check as a new delivery is. Its attempts
   * so far stay as they were.
   */
  replayed(now: DateTime.Utc): Delivery {
    return new Delivery({
      ...this,
      status: "pending",
      completedAt: null,
      readyAt: now,
      retries: 0,
      dueAt: DateTime.addDuration(now, requeueAfter),
      claimedUntil: null,
    });
  }

  /**
   * The delivery owed while nobody may be told of it (its environment is
   * paused): due at `now`, so the first sweep that runs once it may tells
   * its sender, instead of waiting out a check meant for one already told.
   */
  untold(now: DateTime.Utc): Delivery {
    return new Delivery({ ...this, dueAt: now });
  }

  /**
   * A machine's delivery once its environment is resumed after a pause:
   * ready again from `now`, and due a check as a new delivery is. No
   * machine could take it while the environment was paused, so the hour it
   * is given to be taken counts from when one can, not from before the
   * pause. The machine listening is told of it as it is resumed, so the
   * sweep need not tell it again at once.
   */
  resumed(now: DateTime.Utc): Delivery {
    return new Delivery({
      ...this,
      readyAt: now,
      dueAt: DateTime.addDuration(now, requeueAfter),
    });
  }

  /** The delivery left for a machine, not due again until `until`. */
  waitingForMachine(until: DateTime.Utc): Delivery {
    return new Delivery({ ...this, dueAt: until });
  }

  /**
   * The delivery once its sender (a dispatcher, or a machine) has taken it:
   * nobody else may until the lease runs out, and it is not due again
   * before then either.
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
   * the next time doubles as it stays unsent, so one that stays pending
   * through a long queue backlog does not flood the queue with copies.
   */
  requeued(now: DateTime.Utc): Delivery {
    return new Delivery({
      ...this,
      dueAt: DateTime.addDuration(now, nextLookAfter(this.readyAt, now)),
    });
  }

  /**
   * The delivery after this attempt. Delivered if it succeeded. If not, and
   * the dispatcher sends it and the schedule has a wait left, it stays
   * pending until the end of that wait, jittered, or of what the answer's
   * `Retry-After` asked when that is longer: then it is due, and claimable,
   * again. Otherwise it has failed, whatever `Retry-After` asked.
   */
  afterAttempt(attempt: Attempt, at: DateTime.Utc, retry: Retry): Delivery {
    const tried = {
      ...this,
      attemptCount: attempt.number,
      lastOutcome: attempt.outcome._tag,
      lastDurationMillis: attempt.durationMillis,
      responseStatus: responseStatus(attempt.outcome),
      claimedUntil: null,
    };
    const ok = succeeded(attempt.outcome);
    const wait =
      ok || !this.isDispatched
        ? Option.none<Duration.Duration>()
        : RetrySchedule.waitBefore(retry.waits, this.retries);
    if (Option.isSome(wait)) {
      const readyAt = DateTime.addDuration(
        at,
        RetryAfter.lengthened(
          RetrySchedule.jittered(wait.value, retry.draw),
          RetryAfter.asked(attempt.outcome, at),
        ).wait,
      );
      return new Delivery({
        ...tried,
        status: "pending",
        completedAt: null,
        retries: this.retries + 1,
        readyAt,
        dueAt: readyAt,
      });
    }
    return new Delivery({
      ...tried,
      status: ok ? "delivered" : "failed",
      completedAt: at,
      dueAt: null,
    });
  }

  /** When its next attempt is to be made, while it is pending. */
  get nextAttemptAt(): DateTime.Utc | null {
    return this.isPending ? this.readyAt : null;
  }
}
