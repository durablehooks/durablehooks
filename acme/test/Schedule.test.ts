/**
 * What is due in a minute: worked out from the minute alone, exactly each
 * scenario's rate over an hour, and named so a second tick sends nothing
 * twice.
 */
import { describe, expect, test } from "bun:test";
import * as EventIds from "../src/domain/EventIds.ts";
import * as Schedule from "../src/domain/Schedule.ts";
import { all } from "../src/scenarios/Scenarios.ts";
import { at } from "./support.ts";

const hourOf = (from: number, volume = 1) =>
  Array.from({ length: 60 }, (_, offset) =>
    Schedule.dueIn(from + offset, all, volume),
  ).flat();

describe("dueIn", () => {
  const minute = Schedule.minuteOf(at("2026-11-30T12:00:00Z"));

  test("sends each scenario's rate in every hour", () => {
    const counts = new Map<string, number>();
    for (const due of hourOf(minute)) {
      counts.set(due.scenario.name, (counts.get(due.scenario.name) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual(
      Object.fromEntries(
        all.map((scenario) => [scenario.name, scenario.perHour]),
      ),
    );
  });

  test("about 13,000 events a day at volume 1, six of them steady a minute", () => {
    expect(hourOf(minute).length * 24).toBe(12_000);
    expect(
      Schedule.dueIn(minute, all, 1).filter(
        (due) => due.scenario.name === "steady",
      ),
    ).toHaveLength(6);
  });

  test("scales with the volume, and never to none", () => {
    expect(hourOf(minute, 2).length).toBe(1000);
    const once = hourOf(minute, 0.1).filter(
      (due) => due.scenario.name === "replay",
    );
    expect(once).toHaveLength(1);
    expect(hourOf(minute, 0)).toHaveLength(0);
  });

  test("the same minute always has the same events, each named once", () => {
    const first = Schedule.dueIn(minute, all, 1).map((due) =>
      EventIds.make(minute, due.scenario.name, due.n),
    );
    const again = Schedule.dueIn(minute, all, 1).map((due) =>
      EventIds.make(minute, due.scenario.name, due.n),
    );
    expect(again).toEqual(first);
    expect(new Set(first).size).toBe(first.length);
  });

  test("the scenarios sending once an hour do not share a minute", () => {
    const minutes = (name: string) =>
      Array.from({ length: 60 }, (_, offset) => minute + offset).filter(
        (candidate) =>
          Schedule.dueIn(candidate, all, 1).some(
            (due) => due.scenario.name === name,
          ),
      );
    expect(minutes("exhausted")).toHaveLength(1);
    expect(minutes("replay")).toHaveLength(1);
    expect(minutes("exhausted")).not.toEqual(minutes("replay"));
  });
});

describe("event names", () => {
  test("say the minute, the scenario and the place, and sort by time", () => {
    const minute = Schedule.minuteOf(at("2026-11-30T12:01:30Z"));
    expect(EventIds.make(minute, "retry", 0)).toBe(
      "20261130T1201Z-retry-00" as never,
    );
    expect(
      EventIds.make(minute - 1, "steady", 5) <
        EventIds.make(minute, "fan-out", 0),
    ).toBe(true);
  });

  test("a minute's prefix sorts after every earlier event and before its own", () => {
    const minute = Schedule.minuteOf(at("2026-11-30T12:01:00Z"));
    const cutoff = EventIds.before(minute);
    expect(EventIds.make(minute - 1, "steady", 99) < cutoff).toBe(true);
    expect(EventIds.make(minute, "fan-out", 0) < cutoff).toBe(false);
  });
});
