/**
 * An environment's activity over one window, as the overview shows it:
 * what it received and delivered, step by step, by source and by
 * destination. A read model, in its own module so the API and its clients
 * can name it without loading `ActivityOverview`, which reads it.
 *
 * **Held** webhooks (docs/signatures.md) are a part of those received, as
 * failed deliveries are a part of those settled: `received` is every
 * webhook stored, whatever its verdict, and `held` the ones of them given
 * no delivery because they failed verification. The fields were added
 * after the rest, so an answer without them reads as none held.
 *
 * A destination also says how it stands now, whatever the window: how
 * many of its deliveries are **pending**, and of them **retrying** (with
 * attempts behind them), when the soonest of those is tried again, and
 * its **last attempt** (the latest made to it, whichever delivery it was
 * of). A source says how many of its deliveries are pending and retrying
 * too. The counts cannot say that: they count attempts and settlements in
 * five-minute slots, not deliveries waiting. Those fields were added
 * later too, so an answer without them reads as nothing pending or
 * retrying and no attempt known; and the overview reads them off a
 * bounded number of rows (`retryingReadCap`), as it does everything.
 */
import { Effect, Schema } from "effect";
import { OutcomeKind } from "../domain/Attempt.ts";
import * as Stats from "../domain/Stats.ts";

/**
 * The most pending deliveries the overview reads to count those pending
 * and retrying by destination and source, the soonest due first: past it,
 * each one's `pending` and `retrying` may be short, and the answer says so
 * (`retryingMore`).
 */
export const retryingReadCap = 1000;

/** A count added later: an answer from before it reads as 0. */
const Later = Schema.Int.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(0)),
  Schema.withConstructorDefault(Effect.succeed(0)),
);

/**
 * The last attempt at a destination, as the overview says it: when it
 * started, how long it took, and what came of it, without the response's
 * body.
 */
export const LastAttempt = Schema.Struct({
  at: Schema.DateTimeUtc,
  durationMillis: Schema.Int,
  outcome: OutcomeKind,
  /** The status it answered with; `null` unless `outcome` is `Responded`. */
  status: Schema.NullOr(Schema.Int),
});
export type LastAttempt = typeof LastAttempt.Type;

/** Whether the destination accepted it: a 2xx, as `Attempt.succeeded`. */
export const accepted = (attempt: LastAttempt): boolean =>
  attempt.outcome === "Responded" &&
  attempt.status !== null &&
  attempt.status >= 200 &&
  attempt.status < 300;

/**
 * One bar of the chart: what settled in one step of the window, and how
 * many attempts failed and were scheduled to be tried again.
 */
export const ActivityStep = Schema.Struct({
  /** When the step starts. */
  at: Schema.DateTimeUtc,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
  /** Webhooks received in the step and held by verification. */
  held: Later,
});
export type ActivityStep = typeof ActivityStep.Type;

export const SourceActivity = Schema.Struct({
  /** The source's name, or `null` for requests whose path names none. */
  source: Schema.NullOr(Schema.String),
  received: Schema.Int,
  /** Of those received, the ones held by verification. */
  held: Later,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
  /**
   * Its deliveries pending now, whenever they were created, retrying
   * included. Read among the `retryingReadCap` pending deliveries soonest
   * due.
   */
  pending: Later,
  /** Of those, the ones with attempts behind them. */
  retrying: Later,
});
export type SourceActivity = typeof SourceActivity.Type;

export const DestinationActivity = Schema.Struct({
  destination: Schema.String,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
  /**
   * Its deliveries pending now, whenever they were created: those not yet
   * tried and those retrying. Read among the `retryingReadCap` pending
   * deliveries soonest due.
   */
  pending: Later,
  /**
   * Of those, the ones with attempts behind them: each waits to be tried
   * again.
   */
  retrying: Later,
  /** When the soonest of those is ready to be tried again; `null` if none. */
  nextAttemptAt: Schema.NullOr(Schema.DateTimeUtc).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
  /**
   * The latest attempt made to it, whenever it was and whichever delivery
   * it was of: what the destination last answered. `null` when none of its
   * deliveries has been tried.
   */
  lastAttempt: Schema.NullOr(LastAttempt).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
});
export type DestinationActivity = typeof DestinationActivity.Type;

/** An environment's activity over one window. */
export class Activity extends Schema.Class<Activity>(
  "@durablehooks/delivery/Activity",
)({
  window: Stats.Window,
  from: Schema.DateTimeUtc,
  /** The end of the newest step, which is still filling. */
  until: Schema.DateTimeUtc,
  /** The width of one step of `steps`, in milliseconds. */
  stepMillis: Schema.Int,
  /** Requests received in the window. */
  received: Schema.Int,
  /** Requests received in the window of the same length before this one. */
  receivedBefore: Schema.Int,
  /**
   * Of the requests received in the window, those held: stored, failed
   * verification under `enforce`, and given no delivery.
   */
  held: Later,
  /** Deliveries settled in the window as delivered. */
  delivered: Schema.Int,
  /** Deliveries settled in the window as failed. */
  failed: Schema.Int,
  /**
   * Attempts in the window that failed and left their delivery pending, to
   * be tried again. A delivery retried three times counts three.
   */
  retried: Schema.Int,
  /** Deliveries pending now, whenever they were created. */
  pending: Schema.Int,
  /**
   * How long destinations took to answer in the window, in milliseconds:
   * the duration half of the attempts were within, and the one 95 in 100
   * were. `null` when no attempt was made. Read off duration buckets, so
   * each is accurate to the width of one.
   */
  responseMillis: Schema.NullOr(
    Schema.Struct({ median: Schema.Int, p95: Schema.Int }),
  ),
  /** Every step of the window, oldest first, empty ones included. */
  steps: Schema.Array(ActivityStep),
  /**
   * Busiest first. Every source with something in the window, and every
   * one with deliveries retrying now.
   */
  sources: Schema.Array(SourceActivity),
  /**
   * Most failures first, then most retrying, then most attempts retried.
   * Every destination with something in the window, and every one with
   * deliveries retrying now, though nothing of it was in the window.
   */
  destinations: Schema.Array(DestinationActivity),
  /**
   * Whether more were pending than were read to count those pending and
   * retrying (`retryingReadCap`), so a destination's or a source's
   * `pending` and `retrying` may be short: a destination counted none
   * retrying may have some all the same.
   */
  retryingMore: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false)),
  ),
}) {}
