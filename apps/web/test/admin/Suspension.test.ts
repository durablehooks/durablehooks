/**
 * Which suspend in the log an environment is suspended by: picked by its
 * time against the pause's, never by its place or its outcome.
 */
import { describe, expect, test } from "bun:test";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { DateTime } from "effect";
import { suspendedBy } from "../../src/admin/domain/Suspension.ts";
import { entry } from "./fixtures.ts";

const since = DateTime.makeUnsafe("2026-11-27T10:00:00Z");

const suspend = (index: number, at: DateTime.Utc) =>
  entry(index, { action: ActionName.make("environment.suspend"), at });

describe("suspendedBy", () => {
  test("the newest suspend begun no later than the pause", () => {
    const again = suspend(3, DateTime.add(since, { minutes: 5 }));
    const made = suspend(2, DateTime.subtract(since, { seconds: 1 }));
    const earlier = suspend(1, DateTime.subtract(since, { days: 2 }));

    expect(suspendedBy([again, made, earlier], since)?.id).toBe(made.id);
  });

  test("a clock a moment behind does not hide it", () => {
    // The row is stamped by the admin Worker and the pause by the object.
    const made = suspend(1, DateTime.add(since, { seconds: 1 }));

    expect(suspendedBy([made], since)?.id).toBe(made.id);
  });

  test("none when every suspend read began after the pause", () => {
    const again = suspend(1, DateTime.add(since, { minutes: 5 }));

    expect(suspendedBy([again], since)).toBeUndefined();
    expect(suspendedBy([], since)).toBeUndefined();
  });
});
