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

/** An hour `index` hours after noon, at these versions. */
const hour = (
  index: number,
  versions: { version: number; sent: number; settled: number },
) =>
  new MeterHour({
    hour: DateTime.add(noon, { hours: index }),
    version: versions.version,
    sentVersion: versions.sent,
    settledVersion: versions.settled,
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

  test("sending again is due at once when nothing was ever sent", () => {
    expect(FlushSchedule.resendAt(schedule, FlushState.initial)).toBeNull();
    expect(FlushSchedule.resendIsDue(schedule, FlushState.initial, noon)).toBe(
      true,
    );
  });

  test("sending again is due when the wait since the last report is over", () => {
    const state = new FlushState({ lastSentAt: noon, unconfirmedSends: 2 });

    expect(FlushSchedule.resendAt(schedule, state)).toEqual(
      DateTime.add(noon, { minutes: 20 }),
    );
    expect(
      FlushSchedule.resendIsDue(
        schedule,
        state,
        DateTime.add(noon, { minutes: 19 }),
      ),
    ).toBe(false);
    expect(
      FlushSchedule.resendIsDue(
        schedule,
        state,
        DateTime.add(noon, { minutes: 20 }),
      ),
    ).toBe(true);
  });

  test("an hour knows whether it is unsettled and whether it is unsent", () => {
    const counted = hour(0, { version: 3, sent: 2, settled: 1 });
    const waiting = hour(0, { version: 3, sent: 3, settled: 1 });
    const settled = hour(0, { version: 3, sent: 3, settled: 3 });

    expect([counted.isUnsettled, counted.isUnsent]).toEqual([true, true]);
    expect([waiting.isUnsettled, waiting.isUnsent]).toEqual([true, false]);
    expect([settled.isUnsettled, settled.isUnsent]).toEqual([false, false]);
    expect(counted.totals.version).toBe(3);
    expect(counted.totals.meters).toEqual({ requests: 3 });
  });

  describe("which hours a report holds", () => {
    const waiting = hour(0, { version: 2, sent: 2, settled: 1 });
    const counted = hour(1, { version: 4, sent: 2, settled: 2 });

    test("none when nothing is unsettled", () => {
      expect(
        FlushSchedule.toSend({ unsettled: [], unsent: [], resendIsDue: true }),
      ).toEqual([]);
    });

    test("none while everything unsettled was sent and the wait is not over", () => {
      expect(
        FlushSchedule.toSend({
          unsettled: [waiting],
          unsent: [],
          resendIsDue: false,
        }),
      ).toEqual([]);
    });

    test("every unsettled hour once one was counted since it was sent", () => {
      expect(
        FlushSchedule.toSend({
          unsettled: [waiting, counted],
          unsent: [counted],
          resendIsDue: false,
        }),
      ).toEqual([waiting, counted]);
    });

    test("every unsettled hour once the wait to send again is over", () => {
      expect(
        FlushSchedule.toSend({
          unsettled: [waiting],
          unsent: [],
          resendIsDue: true,
        }),
      ).toEqual([waiting]);
    });

    test("the hours counted since, when they are beyond the oldest unsettled that fit", () => {
      const beyond = hour(9, { version: 1, sent: 0, settled: 0 });

      expect(
        FlushSchedule.toSend({
          unsettled: [waiting, counted],
          unsent: [beyond],
          resendIsDue: false,
        }),
      ).toEqual([beyond]);
    });
  });

  describe("a deployment's own interval", () => {
    const decode = Schema.decodeUnknownExit(
      FlushSchedule.IntervalSecondsFromString,
    );

    test("is whole seconds, at least one", () => {
      expect(Exit.isSuccess(decode("1"))).toBe(true);
      expect(Exit.isSuccess(decode("300"))).toBe(true);
      for (const bad of ["0", "-5", "1.5", "five", ""]) {
        expect(Exit.isFailure(decode(bad))).toBe(true);
      }
    });

    test("sends again after two intervals, growing to twelve, and holds a week", () => {
      const own = FlushSchedule.fromIntervalSeconds(1);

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
  });
});
