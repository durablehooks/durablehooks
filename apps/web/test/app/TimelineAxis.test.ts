/**
 * The timeline's axis (docs/timeline.md, "The time axis"), as plain
 * functions: an interval up to a second drawn by its square root, one over
 * it a break of fixed width, the rest stretched up to six times to the
 * room, a clock where a burst begins when there is room, and runs of
 * attempts that failed alike drawn as one bar.
 */
import { describe, expect, test } from "bun:test";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import type { Step } from "@durablehooks/delivery/domain/RequestTimeline";
import { DateTime } from "effect";
import * as Axis from "../../src/app/domain/TimelineAxis.ts";
import { failedThenReplayed, retrying } from "./timelines.ts";

describe("TimelineAxis", () => {
  test("an interval up to a second is 4 px and 56 px by its square root", () => {
    expect(Axis.gapWidth(0)).toBe(4);
    expect(Axis.gapWidth(1000)).toBe(60);
    expect(Axis.gapWidth(250)).toBe(32);
    // A 3 ms check and an 84 ms attempt are both seen, in order.
    expect(Axis.gapWidth(3)).toBeLessThan(Axis.gapWidth(84));
  });

  test("over a second is a break of 56 px, whatever its length", () => {
    const axis = Axis.make([0, 1001, 1001 + 86_400_000]);
    expect(axis.breaks).toHaveLength(2);
    expect(axis.flex).toBe(0);
    expect(Axis.width(axis, 1000)).toBe(112);
    expect(Axis.offset(axis, 1001, 1000)).toBe(56);
  });

  test("what is not a break stretches to the room, at most six times", () => {
    // 0 → 250 ms → 1250 ms: 32 px, then 60 px, then a break.
    const axis = Axis.make([0, 250, 1250, 5000]);
    expect(axis.flex).toBe(92);
    expect(Axis.minWidth(axis)).toBe(148);
    expect(Axis.stretch(axis, 148)).toBe(1);
    expect(Axis.stretch(axis, 56 + 184)).toBe(2);
    expect(Axis.stretch(axis, 10_000)).toBe(6);
    expect(Axis.offset(axis, 250, 56 + 184)).toBe(64);
    expect(Axis.offset(axis, 5000, 56 + 184)).toBe(56 + 184);
    // Never narrower than it is: past the room, it scrolls.
    expect(Axis.stretch(axis, 50)).toBe(1);
    expect(Axis.fits(axis, 147)).toBe(false);
  });

  test("as CSS, the breaks are fixed and the rest a share of the room", () => {
    const axis = Axis.make([0, 250, 1250, 5000]);
    expect(Axis.left(axis, 0)).toBe("0px");
    expect(Axis.left(axis, 5000)).toBe(
      "calc(56px + min(100% - 56px, 552px) * 1)",
    );
    expect(Axis.left(axis, 250)).toBe(
      "calc(0px + min(100% - 56px, 552px) * 0.3478)",
    );
  });

  test("a moment between two is placed in proportion, inside a break too", () => {
    const axis = Axis.make([0, 1000, 31_000]);
    expect(Axis.place(axis, 500)).toEqual({ breaks: 0, flex: 30 });
    expect(Axis.place(axis, 16_000)).toEqual({ breaks: 0.5, flex: 60 });
    expect(Axis.place(axis, 99_000)).toEqual({ breaks: 1, flex: 60 });
  });

  test("something still going on adds a tail after the last moment", () => {
    const axis = Axis.make([0, 10], { tail: true });
    expect(Axis.end(axis)).toEqual({ breaks: 1, flex: axis.flex });
    expect(Axis.minWidth(axis)).toBe(56 + axis.flex);
  });

  test("a clock where each burst begins, where it has room", () => {
    const axis = Axis.make([0, 10, 5000, 5010, 7000, 60_000]);
    expect(Axis.bursts(axis)).toEqual([0, 5000, 7000, 60_000]);
    // Labels 100 px wide: each break is 56, so every other one has room.
    expect(Axis.clocks(axis, () => 100)).toEqual([0, 7000]);
    expect(Axis.clocks(axis, () => 10)).toEqual([0, 5000, 7000, 60_000]);
  });

  test("three or more attempts that failed alike are one bar, the last apart", () => {
    const lane = failedThenReplayed().lanes[1];
    if (lane === undefined) throw new Error("no lane");
    const drawn = Axis.runs(lane.steps);
    const run = drawn[0];
    expect(run?._tag).toBe("Run");
    expect(
      run?._tag === "Run" && run.attempts.map((each) => each.number),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(run?._tag === "Run" && run.failedAs).toBe("TimedOut");
    // The wait before the sixth, the sixth, how it ended, the replay and
    // the attempt that delivered it.
    expect(drawn.slice(1).map((step) => step._tag)).toEqual([
      "Waited",
      "Attempt",
      "Ended",
      "Replayed",
      "Attempt",
    ]);
  });

  test("two alike, or alike but for their status, are not a run", () => {
    const lane = retrying().lanes[1];
    if (lane === undefined) throw new Error("no lane");
    expect(Axis.runs(lane.steps)).toEqual(lane.steps);
  });

  test("an attempt not sent never runs with ones that could not connect", () => {
    const at = (millis: number) => DateTime.makeUnsafe(millis);
    const attempt = (number: number, notSent: boolean): Step => ({
      _tag: "Attempt",
      attemptId: AttemptId.make(`att_01M8E3EC4TV8ZV9Y0EM9DK9${number}00`),
      number,
      startedAt: at(number * 60_000),
      durationMillis: 3,
      outcome: "Unreachable",
      status: null,
      url: "https://example.test/hooks",
      ...(notSent ? { notSent: "Not sent: not a public address." } : {}),
    });
    const retry = (number: number): Step => ({
      _tag: "Waited",
      reason: "retry",
      from: at(number * 60_000 + 3),
      to: at((number + 1) * 60_000),
    });
    // Refused once, then three that could not connect.
    const steps = [
      attempt(1, true),
      retry(1),
      attempt(2, false),
      retry(2),
      attempt(3, false),
      retry(3),
      attempt(4, false),
    ];
    const drawn = Axis.runs(steps);
    expect(drawn[0]).toEqual(steps[0]);
    const run = drawn.find((step) => step._tag === "Run");
    expect(run?._tag === "Run" && run.failedAs).toBe("Unreachable");
    expect(
      run?._tag === "Run" && run.attempts.map((each) => each.number),
    ).toEqual([2, 3]);
  });

  test("a long lane does not fit the room until its run is one bar", () => {
    const lane = failedThenReplayed().lanes[1];
    if (lane === undefined) throw new Error("no lane");
    const whole = Axis.make(Axis.momentsOf(lane.steps));
    const folded = Axis.make(Axis.momentsOf(Axis.runs(lane.steps)));
    expect(Axis.fits(whole, Axis.room)).toBe(false);
    expect(Axis.fits(folded, Axis.room)).toBe(true);
  });
});
