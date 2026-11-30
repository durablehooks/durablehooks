/**
 * A span of time a question of the ledger is asked over, and the grain it
 * is read at: whole hours (read from the hours) or whole UTC days (read
 * from the days).
 *
 * Every read takes one, so a read does not know what asked it: the control
 * plane's windows (`UsageWindow.ts`) and a billing period are both a
 * range. It starts and ends on its grain's boundaries, since a total
 * cannot be cut finer than it was counted, and holds at most
 * `maxBuckets` of them, so a series of it is a bounded thing to build.
 */
import { DateTime, Duration, Schema } from "effect";
import * as Day from "./Day.ts";
import * as Hour from "./Hour.ts";

/** What a range is read at: by the hour, or by the UTC day. */
export const Grain = Schema.Literals(["hour", "day"]);
export type Grain = typeof Grain.Type;

/** The length of one step of a grain, in milliseconds. */
export const stepMillis = (grain: Grain): number =>
  Duration.toMillis(grain === "hour" ? Hour.length : Day.length);

/** The most steps a range may hold: over a year of hours. */
export const maxBuckets = 10_000;

const aligned = Schema.makeFilter(
  (range: {
    readonly from: DateTime.Utc;
    readonly until: DateTime.Utc;
    readonly grain: Grain;
  }) => {
    const step = stepMillis(range.grain);
    const from = DateTime.toEpochMillis(range.from);
    const until = DateTime.toEpochMillis(range.until);
    if (from % step !== 0 || until % step !== 0) {
      return `a range by the ${range.grain} starts and ends on a whole ${range.grain} in UTC`;
    }
    if (until <= from) {
      return "a range ends after it starts";
    }
    if ((until - from) / step > maxBuckets) {
      return `a range holds at most ${maxBuckets} steps`;
    }
    return undefined;
  },
);

export class UsageRange extends Schema.Class<UsageRange>(
  "@durablehooks/usage/UsageRange",
)(
  Schema.Struct({
    /** The first moment in it: the start of an hour or a day. */
    from: Schema.DateTimeUtc,
    /** The first moment after it. */
    until: Schema.DateTimeUtc,
    grain: Grain,
  }).check(aligned),
) {
  /** `from`, in milliseconds. */
  get fromMillis(): number {
    return DateTime.toEpochMillis(this.from);
  }

  /** `until`, in milliseconds. */
  get untilMillis(): number {
    return DateTime.toEpochMillis(this.until);
  }

  /** The length of one step, in milliseconds. */
  get stepMillis(): number {
    return stepMillis(this.grain);
  }

  /**
   * The range of the same length and grain that ends where this one
   * starts: what a number is compared with to say how it moved.
   */
  get previous(): UsageRange {
    return new UsageRange({
      from: DateTime.makeUnsafe(2 * this.fromMillis - this.untilMillis),
      until: this.from,
      grain: this.grain,
    });
  }

  /** The start of every step in it, oldest first. */
  get buckets(): ReadonlyArray<DateTime.Utc> {
    const all: Array<DateTime.Utc> = [];
    for (
      let at = this.fromMillis;
      at < this.untilMillis;
      at += this.stepMillis
    ) {
      all.push(DateTime.makeUnsafe(at));
    }
    return all;
  }
}
