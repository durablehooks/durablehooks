/**
 * Which suspend in the log an environment is suspended by: the one that was
 * running when the object stamped the pause, never picked by its place or
 * its outcome, and nobody when that cannot be told.
 */
import { describe, expect, test } from "bun:test";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { DateTime } from "effect";
import { suspendedBy } from "../../src/admin/domain/Suspension.ts";
import { entry } from "./fixtures.ts";

const since = DateTime.makeUnsafe("2026-11-27T10:00:00Z");

/** A suspend begun `startMillis` from the pause that ran for `forMillis`. */
const suspend = (index: number, startMillis: number, forMillis = 400) => {
  const at = DateTime.add(since, { milliseconds: startMillis });
  return entry(index, {
    action: ActionName.make("environment.suspend"),
    at,
    endedAt: DateTime.add(at, { milliseconds: forMillis }),
  });
};

describe("suspendedBy", () => {
  test("the suspend that was running when the pause was stamped", () => {
    const again = suspend(3, 5 * 60_000);
    const made = suspend(2, -200);
    const earlier = suspend(1, -2 * 24 * 60 * 60_000);

    expect(suspendedBy([again, made, earlier], since)?.id).toBe(made.id);
  });

  test("a repeat within a second of the pause leaves nobody named", () => {
    // Either could have made it, on clocks a moment apart: with the admin
    // Worker's half a second behind, the repeat is the one that fits them.
    const repeat = suspend(2, 500);
    const made = suspend(1, -200);

    expect(suspendedBy([repeat, made], since)).toBeUndefined();
    expect(
      suspendedBy([suspend(2, -100, 400), suspend(1, -700, 400)], since),
    ).toBeUndefined();
  });

  test("a repeat more than a second later is not taken for it", () => {
    const repeat = suspend(2, 1_500);
    const made = suspend(1, -200);

    expect(suspendedBy([repeat, made], since)?.id).toBe(made.id);
  });

  test("a clock a moment apart does not hide it", () => {
    // The row is stamped by the admin Worker and the pause by the object.
    const ahead = suspend(1, 300);
    const behind = suspend(1, -900, 400);

    expect(suspendedBy([ahead], since)?.id).toBe(ahead.id);
    expect(suspendedBy([behind], since)?.id).toBe(behind.id);
  });

  test("nobody when two could have, give or take the clocks", () => {
    const one = suspend(2, 600);
    const other = suspend(1, 200);

    expect(suspendedBy([one, other], since)).toBeUndefined();
  });

  test("one whose end was never recorded is it only near its start", () => {
    const at = DateTime.subtract(since, { seconds: 2 });
    const unended = entry(1, {
      action: ActionName.make("environment.suspend"),
      at,
      outcome: "started",
      endedAt: null,
    });
    const stale = entry(2, {
      action: ActionName.make("environment.suspend"),
      at: DateTime.subtract(since, { days: 4 }),
      outcome: "started",
      endedAt: null,
    });

    expect(suspendedBy([unended, stale], since)?.id).toBe(unended.id);
    expect(suspendedBy([stale], since)).toBeUndefined();
  });

  test("nobody when every suspend read ran at another time", () => {
    expect(suspendedBy([suspend(1, 5 * 60_000)], since)).toBeUndefined();
    expect(suspendedBy([], since)).toBeUndefined();
  });
});
