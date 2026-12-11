/** The retry schedule's waits, its jitter, and the setting that replaces it. */
import { describe, expect, test } from "bun:test";
import { Duration, Option, Schema } from "effect";
import {
  defaultWaits,
  jittered,
  maxJitter,
  waitBefore,
  WaitsFromString,
} from "../src/domain/RetrySchedule.ts";

const decode = Schema.decodeUnknownSync(WaitsFromString);
const decodeOption = Schema.decodeUnknownOption(WaitsFromString);

describe("RetrySchedule", () => {
  test("ten attempts in just under a day", () => {
    expect(defaultWaits.map(Duration.toSeconds)).toEqual([
      30, 120, 600, 1800, 3600, 7200, 14_400, 28_800, 28_800,
    ]);
    const total = defaultWaits.reduce(Duration.sum, Duration.zero);
    expect(Duration.toHours(total)).toBeLessThan(24);
    expect(Duration.toHours(total)).toBeGreaterThan(23);
  });

  test("the wait before the next retry follows how many there have been, until none is left", () => {
    expect(waitBefore(defaultWaits, 0)).toEqual(
      Option.some(Duration.seconds(30)),
    );
    expect(waitBefore(defaultWaits, 8)).toEqual(Option.some(Duration.hours(8)));
    expect(waitBefore(defaultWaits, 9)).toEqual(Option.none());
    expect(waitBefore([], 0)).toEqual(Option.none());
  });

  test("jitter lengthens a wait by up to a tenth, and never shortens it", () => {
    const wait = Duration.minutes(10);

    expect(jittered(wait, 0)).toEqual(wait);
    expect(jittered(wait, 0.5)).toEqual(Duration.seconds(630));
    expect(Duration.toMillis(jittered(wait, 0.999_999))).toBeLessThan(
      Duration.toMillis(wait) * (1 + maxJitter),
    );
    // Out of range draws are held to it.
    expect(jittered(wait, -1)).toEqual(wait);
    expect(jittered(wait, 2)).toEqual(Duration.seconds(660));
  });

  test("the setting is seconds separated by commas; empty is no retries", () => {
    const millis = (text: string) => decode(text).map(Duration.toMillis);
    expect(millis("30,120,600")).toEqual([30_000, 120_000, 600_000]);
    expect(millis(" 1, 2 ")).toEqual([1_000, 2_000]);
    // A local stack's waits are fractions of a second.
    expect(millis("0.02,1.5")).toEqual([20, 1_500]);
    expect(decode("")).toEqual([]);
  });

  test("anything else in the setting is refused", () => {
    for (const text of ["30,abc", "0", "0.0001", "-1", "30;60"]) {
      expect(Option.isNone(decodeOption(text))).toBe(true);
    }
  });
});
