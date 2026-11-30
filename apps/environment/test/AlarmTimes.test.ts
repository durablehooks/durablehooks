/**
 * The rules of the one alarm its two askers share: when it is set, what an
 * ask or a cancel changes, and who runs when it fires.
 */
import { describe, expect, test } from "bun:test";
import * as AlarmTimes from "../src/AlarmTimes.ts";

const t = (minutes: number) => minutes * 60_000;

describe("AlarmTimes", () => {
  describe("the alarm", () => {
    test.each([
      [{ sweep: null, usage: null }, null],
      [{ sweep: t(3), usage: null }, t(3)],
      [{ sweep: null, usage: t(5) }, t(5)],
      [{ sweep: t(3), usage: t(5) }, t(3)],
      [{ sweep: t(9), usage: t(5) }, t(5)],
    ] satisfies Array<[AlarmTimes.Times, number | null]>)(
      "for %o is %p",
      (times, at) => {
        expect(AlarmTimes.alarmAt(times)).toBe(at);
      },
    );
  });

  describe("asking", () => {
    test("sets an asker's time when it had none", () => {
      expect(AlarmTimes.ask(AlarmTimes.none, "usage", t(5))).toEqual({
        sweep: null,
        usage: t(5),
      });
    });

    test("moves an asker's own time earlier", () => {
      expect(
        AlarmTimes.ask({ sweep: t(9), usage: t(5) }, "sweep", t(2)),
      ).toEqual({ sweep: t(2), usage: t(5) });
    });

    test("never moves an asker's time later, nor to the same: nothing changes", () => {
      const times = { sweep: t(3), usage: t(5) };
      expect(AlarmTimes.ask(times, "usage", t(8))).toBeNull();
      expect(AlarmTimes.ask(times, "usage", t(5))).toBeNull();
    });

    test("leaves the other asker's time as it is, even when later", () => {
      expect(
        AlarmTimes.ask({ sweep: t(1), usage: null }, "usage", t(5)),
      ).toEqual({ sweep: t(1), usage: t(5) });
    });
  });

  describe("cancelling", () => {
    test("clears only the asker's own time: a paused sweep keeps usage's", () => {
      const next = AlarmTimes.cancel({ sweep: t(1), usage: t(5) }, "sweep");
      expect(next).toEqual({ sweep: null, usage: t(5) });
      expect(next === null ? null : AlarmTimes.alarmAt(next)).toBe(t(5));
    });

    test("changes nothing when the asker had none", () => {
      expect(
        AlarmTimes.cancel({ sweep: null, usage: t(5) }, "sweep"),
      ).toBeNull();
    });
  });

  describe("firing", () => {
    test("runs the sweep every time, and usage only once its time has come", () => {
      expect(AlarmTimes.fire({ sweep: t(1), usage: t(5) }, t(1))).toEqual({
        usage: false,
        next: { sweep: null, usage: t(5) },
      });
      expect(AlarmTimes.fire({ sweep: t(1), usage: t(5) }, t(5))).toEqual({
        usage: true,
        next: AlarmTimes.none,
      });
      expect(AlarmTimes.fire({ sweep: null, usage: t(5) }, t(6))).toEqual({
        usage: true,
        next: AlarmTimes.none,
      });
    });

    test("does not report for an alarm usage never asked for", () => {
      expect(AlarmTimes.fire({ sweep: t(1), usage: null }, t(1))).toEqual({
        usage: false,
        next: AlarmTimes.none,
      });
    });

    test("leaves usage's time to set the alarm again when the sweep's came first", () => {
      const { next } = AlarmTimes.fire({ sweep: t(1), usage: t(5) }, t(1));
      expect(AlarmTimes.alarmAt(next)).toBe(t(5));
    });
  });
});
