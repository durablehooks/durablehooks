/**
 * How activity is counted: the slot a moment falls in, the bucket a duration
 * goes in, the percentiles read back off the buckets, and the span of each
 * window.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import * as Stats from "../src/domain/Stats.ts";

const counts = (filled: Record<number, number>): ReadonlyArray<number> =>
  Array.from(
    { length: Stats.durationBuckets },
    (_, index) => filled[index] ?? 0,
  );

describe("Stats", () => {
  test("a moment belongs to the five-minute slot it falls in", () => {
    const slot = Stats.slotOf(DateTime.makeUnsafe("2026-11-28T10:07:42.500Z"));

    expect(slot).toBe(Date.parse("2026-11-28T10:05:00.000Z"));
  });

  test("a duration is counted in the first bucket whose edge it does not pass", () => {
    expect(Stats.durationBucket(0)).toBe(0);
    expect(Stats.durationBucket(10)).toBe(0);
    expect(Stats.durationBucket(11)).toBe(1);
    expect(Stats.durationBucket(142)).toBe(5);
    expect(Stats.durationBucket(30_000)).toBe(Stats.durationBuckets - 1);
  });

  test("no attempts means no percentile", () => {
    expect(Stats.percentile(counts({}), 0.5)).toBeNull();
  });

  test("a percentile is read from inside the bucket it falls in", () => {
    // Ten attempts between 100 and 150 ms: half of them are within 125.
    expect(Stats.percentile(counts({ 5: 10 }), 0.5)).toBe(125);
    // Ninety fast and ten slow: the 95th is half-way into the slow bucket.
    expect(Stats.percentile(counts({ 2: 90, 9: 10 }), 0.95)).toBe(800);
    expect(Stats.percentile(counts({ 2: 90, 9: 10 }), 0.5)).toBe(39);
  });

  test("the slowest bucket ends at the longest an attempt may run", () => {
    const last = Stats.durationBuckets - 1;

    expect(Stats.percentile(counts({ [last]: 4 }), 1)).toBe(30_000);
  });

  test("a window ends with the step that is still filling", () => {
    const now = DateTime.makeUnsafe("2026-11-28T10:07:42Z");

    const day = Stats.span("24h", now);
    expect(DateTime.formatIso(day.until)).toBe("2026-11-28T11:00:00.000Z");
    expect(DateTime.formatIso(day.from)).toBe("2026-11-27T11:00:00.000Z");
    expect(day.stepMillis).toBe(Duration.toMillis(Duration.hours(1)));

    const hour = Stats.span("1h", now);
    expect(DateTime.formatIso(hour.until)).toBe("2026-11-28T10:10:00.000Z");
    expect(DateTime.formatIso(hour.from)).toBe("2026-11-28T09:10:00.000Z");
  });

  test("every window is a whole number of steps, and every step of slots", () => {
    for (const window of Stats.Window.literals) {
      const { length, step } = Stats.shape(window);

      expect(Duration.toMillis(length) % Duration.toMillis(step)).toBe(0);
      expect(Duration.toMillis(step) % Duration.toMillis(Stats.slot)).toBe(0);
    }
  });
});
