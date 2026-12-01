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
 */
import { Effect, Schema } from "effect";
import * as Stats from "../domain/Stats.ts";

/** A count added later: an answer from before it reads as 0. */
const Later = Schema.Int.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(0)),
  Schema.withConstructorDefault(Effect.succeed(0)),
);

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
});
export type SourceActivity = typeof SourceActivity.Type;

export const DestinationActivity = Schema.Struct({
  destination: Schema.String,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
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
  /** Busiest first. */
  sources: Schema.Array(SourceActivity),
  /** Most failures first, then most attempts retried. */
  destinations: Schema.Array(DestinationActivity),
}) {}
