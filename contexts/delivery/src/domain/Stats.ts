/**
 * How an environment's activity is counted, so an overview of a day or a
 * week reads a few hundred small rows and never the requests themselves.
 *
 * Time is cut into slots of five minutes. Each slot counts the requests
 * received in it, the deliveries settled in it and the attempts in it that
 * left theirs to be retried, and sorts how long every attempt recorded in
 * it took into a fixed set of duration buckets. A percentile is then
 * read off the buckets: accurate to the width of one bucket, which is what
 * an overview needs, and it never requires the attempts themselves.
 */
import { DateTime, Duration, Schema } from "effect";
import { maxTimeoutSeconds } from "./Delivery.ts";

/** The width of one slot. Every window is a whole number of them. */
export const slot = Duration.minutes(5);

const slotMillis = Duration.toMillis(slot);

/** The start of the slot a moment falls in, in milliseconds. */
export const slotOf = (time: DateTime.Utc): number =>
  Math.floor(DateTime.toEpochMillis(time) / slotMillis) * slotMillis;

/**
 * The upper edge of each duration bucket, in milliseconds. An attempt that
 * took longer than the last edge goes in one more bucket after them. The
 * edges are closer together where most responses fall.
 */
export const durationEdges = [
  10, 25, 50, 75, 100, 150, 250, 400, 600, 1000, 1500, 2500, 5000, 10_000,
  20_000,
] as const;

/** How many duration buckets there are: one per edge, and one beyond. */
export const durationBuckets = durationEdges.length + 1;

/** Which bucket an attempt of this length is counted in. */
export const durationBucket = (millis: number): number => {
  const index = durationEdges.findIndex((edge) => millis <= edge);
  return index === -1 ? durationEdges.length : index;
};

/** The longest an attempt may run, where the last bucket is taken to end. */
const longestAttemptMillis = Duration.toMillis(
  Duration.seconds(maxTimeoutSeconds),
);

/**
 * The duration below which this share of attempts fell, read off the
 * buckets, or `null` when nothing was counted. Within a bucket the attempts
 * are taken to be spread evenly, and the bucket beyond the last edge is
 * taken to end at the longest an attempt may run.
 */
export const percentile = (
  counts: ReadonlyArray<number>,
  share: number,
): number | null => {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) {
    return null;
  }
  const rank = share * total;
  let below = 0;
  for (let index = 0; index < durationBuckets; index++) {
    const count = counts[index] ?? 0;
    if (count > 0 && below + count >= rank) {
      const lower = index === 0 ? 0 : (durationEdges[index - 1] ?? 0);
      const upper = durationEdges[index] ?? longestAttemptMillis;
      return Math.round(lower + ((rank - below) / count) * (upper - lower));
    }
    below += count;
  }
  return null;
};

/** The spans of time an overview can cover. */
export const Window = Schema.Literals(["1h", "24h", "7d"]);
export type Window = typeof Window.Type;

/**
 * A window's length, and the width of one bar of its chart. Each step is a
 * whole number of slots, and each window a whole number of steps.
 */
export const shape = (
  window: Window,
): { readonly length: Duration.Duration; readonly step: Duration.Duration } => {
  switch (window) {
    case "1h":
      return { length: Duration.hours(1), step: Duration.minutes(5) };
    case "24h":
      return { length: Duration.hours(24), step: Duration.hours(1) };
    case "7d":
      return { length: Duration.days(7), step: Duration.hours(6) };
  }
};

/**
 * The span a window covers at a moment: it ends at the end of the step the
 * moment falls in, so the newest bar is the one still filling.
 */
export const span = (
  window: Window,
  now: DateTime.Utc,
): {
  readonly from: DateTime.Utc;
  readonly until: DateTime.Utc;
  readonly stepMillis: number;
} => {
  const { length, step } = shape(window);
  const stepMillis = Duration.toMillis(step);
  const until =
    Math.floor(DateTime.toEpochMillis(now) / stepMillis) * stepMillis +
    stepMillis;
  return {
    from: DateTime.makeUnsafe(until - Duration.toMillis(length)),
    until: DateTime.makeUnsafe(until),
    stepMillis,
  };
};
