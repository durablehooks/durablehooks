/** Retention's rules: when a request ages out, when to run, the setting. */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration, Option, Schema } from "effect";
import * as Retention from "../src/domain/Retention.ts";

const now = DateTime.makeUnsafe("2026-12-11T12:00:00Z");
const ago = (duration: Duration.Input) =>
  DateTime.subtractDuration(now, Duration.fromInputUnsafe(duration));
const later = (duration: Duration.Input) =>
  DateTime.addDuration(now, Duration.fromInputUnsafe(duration));

const nothingLeft: Retention.Left = {
  full: false,
  waiting: false,
  oldest: null,
  oldestHeld: null,
};

describe("Retention", () => {
  describe("what has aged out", () => {
    test("under a retention past seven days, a held request ages out at seven", () => {
      const cutoffs = Retention.cutoffs(Duration.days(30), now);
      expect(cutoffs.all).toEqual(ago("30 days"));
      expect(cutoffs.held).toEqual(ago("7 days"));
    });

    test("under a shorter one, a held request ages out with the rest", () => {
      const cutoffs = Retention.cutoffs(Duration.days(3), now);
      expect(cutoffs.all).toEqual(ago("3 days"));
      expect(cutoffs.held).toEqual(ago("3 days"));
    });

    test("a request ages out a retention after it was received, a held one at most seven days after", () => {
      const received = ago("1 day");
      expect(Retention.dueAt(received, Duration.days(30), false)).toEqual(
        later("29 days"),
      );
      expect(Retention.dueAt(received, Duration.days(30), true)).toEqual(
        later("6 days"),
      );
      expect(Retention.dueAt(received, Duration.days(3), true)).toEqual(
        later("2 days"),
      );
    });
  });

  describe("when to run next", () => {
    test("after a whole batch, again soon", () => {
      expect(
        Retention.nextRun(now, Duration.days(3), {
          ...nothingLeft,
          full: true,
          oldest: ago("1 day"),
        }),
      ).toEqual(later("10 seconds"));
    });

    test("with nothing left that will age out, never", () => {
      expect(Retention.nextRun(now, Duration.days(3), nothingLeft)).toBeNull();
    });

    test("an idle environment, when its oldest request ages out", () => {
      expect(
        Retention.nextRun(now, Duration.days(3), {
          ...nothingLeft,
          oldest: ago("1 day"),
        }),
      ).toEqual(later("2 days"));
    });

    test("never sooner than an hour after a run that pruned less than a batch", () => {
      expect(
        Retention.nextRun(now, Duration.days(3), {
          ...nothingLeft,
          oldest: DateTime.addDuration(ago("3 days"), Duration.minutes(5)),
        }),
      ).toEqual(later("1 hour"));
    });

    test("a request waiting on a pending delivery is looked at again within the hour", () => {
      expect(
        Retention.nextRun(now, Duration.days(3), {
          ...nothingLeft,
          waiting: true,
        }),
      ).toEqual(later("1 hour"));
      expect(
        Retention.nextRun(now, Duration.days(3), {
          ...nothingLeft,
          waiting: true,
          oldest: ago("1 day"),
        }),
      ).toEqual(later("1 hour"));
    });

    test("a held request ages out first when it is due before the oldest of the rest", () => {
      expect(
        Retention.nextRun(now, Duration.days(30), {
          ...nothingLeft,
          oldest: ago("20 days"),
          oldestHeld: ago("2 days"),
        }),
      ).toEqual(later("5 days"));
      expect(
        Retention.nextRun(now, Duration.days(30), {
          ...nothingLeft,
          oldest: ago("28 days"),
          oldestHeld: ago("2 days"),
        }),
      ).toEqual(later("2 days"));
    });
  });

  describe("DURABLEHOOKS_RETENTION_DAYS", () => {
    const decode = Schema.decodeUnknownOption(Retention.DaysFromString);

    test.each([
      ["1", 1],
      ["3", 3],
      ["30", 30],
      ["400", 400],
    ])("reads %p as %p days", (text, days) => {
      expect(decode(text)).toEqual(Option.some(days));
    });

    test.each([
      "0",
      "-1",
      "1.5",
      "1e1",
      " 3",
      "3 ",
      "3d",
      "",
      "thirty",
      "0x10",
    ])("refuses %p", (text) => {
      expect(Option.isNone(decode(text))).toBe(true);
    });

    test("a number of days is that many days", () => {
      expect(Duration.toHours(Retention.ofDays(3))).toBe(72);
    });
  });
});
