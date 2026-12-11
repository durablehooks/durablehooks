/**
 * The rules of reporting: how long to wait before sending again, and which
 * hours one report holds.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration, Exit, Schema } from "effect";
import * as FlushSchedule from "../src/domain/FlushSchedule.ts";
import { FlushState } from "../src/domain/FlushState.ts";
import { MeterHour } from "../src/domain/MeterHour.ts";

const schedule = FlushSchedule.defaults;
const noon = DateTime.makeUnsafe("2026-11-30T12:00:00.000Z");

/** An hour `index` hours after noon, at these versions, sent at `sentAt`. */
const hour = (
  index: number,
  versions: { version: number; sent: number; settled: number },
  sentAt: DateTime.Utc | null = null,
) =>
  new MeterHour({
    hour: DateTime.add(noon, { hours: index }),
    version: versions.version,
    sentVersion: versions.sent,
    settledVersion: versions.settled,
    sentAt,
    meters: { requests: versions.version },
  });

const minutes = (duration: Duration.Duration) => Duration.toMinutes(duration);

describe("FlushSchedule", () => {
  test("the default reports within five minutes, sends again after ten, and holds a week", () => {
    expect(minutes(schedule.interval)).toBe(5);
    expect(minutes(schedule.resendAfter)).toBe(10);
    expect(minutes(schedule.resendCap)).toBe(60);
    expect(schedule.maxHoursPerReport).toBe(7 * 24);
  });

  test("the wait before sending again doubles with each unconfirmed report, up to an hour", () => {
    expect(
      [0, 1, 2, 3, 4, 5, 20].map((sends) =>
        minutes(FlushSchedule.resendWait(schedule, sends)),
      ),
    ).toEqual([10, 10, 20, 40, 60, 60, 60]);
  });

  test("an hour is due again a whole wait after it was itself sent", () => {
    const state = new FlushState({ unconfirmedSends: 2 });
    const later = DateTime.add(noon, { minutes: 35 });

    expect(FlushSchedule.resendAt(schedule, state, noon)).toEqual(
      DateTime.add(noon, { minutes: 20 }),
    );
    // At 12:35, with a wait of 20 minutes, an hour sent at 12:15 or
    // before is due.
    expect(FlushSchedule.resendCutoff(schedule, state, later)).toEqual(
      DateTime.add(noon, { minutes: 15 }),
    );
  });

  test("an hour knows whether it is unsettled and whether it is unsent", () => {
    const counted = hour(0, { version: 3, sent: 2, settled: 1 });
    const waiting = hour(0, { version: 3, sent: 3, settled: 1 });
    const settled = hour(0, { version: 3, sent: 3, settled: 3 });

    expect([counted.isUnsettled, counted.isUnsent, counted.isWaiting]).toEqual([
      true,
      true,
      false,
    ]);
    expect([waiting.isUnsettled, waiting.isUnsent, waiting.isWaiting]).toEqual([
      true,
      false,
      true,
    ]);
    expect([settled.isUnsettled, settled.isUnsent, settled.isWaiting]).toEqual([
      false,
      false,
      false,
    ]);
    expect(counted.totals.version).toBe(3);
    expect(counted.totals.meters).toEqual({ requests: 3 });
  });

  describe("which hours need sending", () => {
    const cutoff = DateTime.add(noon, { minutes: 10 });
    const before = DateTime.add(noon, { minutes: 5 });
    const after = DateTime.add(noon, { minutes: 15 });

    test("an hour counted since it was sent, however recently it was sent", () => {
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 4, sent: 2, settled: 2 }, after),
          cutoff,
        ),
      ).toBe(true);
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 1, sent: 0, settled: 0 }),
          cutoff,
        ),
      ).toBe(true);
    });

    test("an hour waiting for the ledger, once its own wait is over", () => {
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 2, sent: 2, settled: 1 }, before),
          cutoff,
        ),
      ).toBe(true);
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 2, sent: 2, settled: 1 }, cutoff),
          cutoff,
        ),
      ).toBe(true);
    });

    test("not an hour waiting that was sent within the wait, nor a settled one", () => {
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 2, sent: 2, settled: 1 }, after),
          cutoff,
        ),
      ).toBe(false);
      expect(
        FlushSchedule.needsSending(
          hour(0, { version: 2, sent: 2, settled: 2 }, before),
          cutoff,
        ),
      ).toBe(false);
    });
  });

  describe("a deployment's own interval", () => {
    const decode = Schema.decodeUnknownExit(FlushSchedule.IntervalFromString);

    test("is seconds, a fraction of one included, at least a millisecond", () => {
      expect(Exit.isSuccess(decode("1"))).toBe(true);
      expect(Exit.isSuccess(decode("300"))).toBe(true);
      expect(Exit.isSuccess(decode("0.05"))).toBe(true);
      for (const bad of ["0", "-5", "0.0001", "five", ""]) {
        expect(Exit.isFailure(decode(bad))).toBe(true);
      }
    });

    test("sends again after two intervals, growing to twelve, and holds a week", () => {
      const own = FlushSchedule.fromInterval(Duration.seconds(1));

      expect(Duration.toSeconds(own.interval)).toBe(1);
      expect(Duration.toSeconds(own.resendAfter)).toBe(2);
      expect(Duration.toSeconds(own.resendCap)).toBe(12);
      expect(own.maxHoursPerReport).toBe(schedule.maxHoursPerReport);
      expect(
        [1, 2, 3, 4, 5].map((sends) =>
          Duration.toSeconds(FlushSchedule.resendWait(own, sends)),
        ),
      ).toEqual([2, 4, 8, 12, 12]);
    });

    test("keeps the same proportions to an interval shorter than a second", () => {
      const own = FlushSchedule.fromInterval(Duration.millis(50));

      expect(Duration.toMillis(own.interval)).toBe(50);
      expect(
        [1, 2, 3, 4, 5].map((sends) =>
          Duration.toMillis(FlushSchedule.resendWait(own, sends)),
        ),
      ).toEqual([100, 200, 400, 600, 600]);
    });
  });
});
