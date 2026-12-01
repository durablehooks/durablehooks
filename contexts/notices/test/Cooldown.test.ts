/**
 * When a finding is said: new at once, still true only after its check's
 * cool-down, over (for a state) when a run of its check no longer finds it,
 * and forgotten quietly otherwise once its cool-down has passed; and
 * nothing at all decided for a check that could not run.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import {
  CooldownEntry,
  cooldownOf,
  plan,
  recovers,
} from "../src/domain/Cooldown.ts";
import {
  type Check,
  OperatorListUnreadable,
  StorageNearLimit,
  VolumeSpike,
} from "../src/domain/Found.ts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";

const now = DateTime.makeUnsafe("2026-12-01T10:10:00Z");
const ago = (hours: number) => DateTime.subtract(now, { hours });

const entry = (key: string, check: Check, lastHoursAgo: number) =>
  new CooldownEntry({
    key,
    check,
    firstAt: ago(lastHoursAgo + 10),
    lastAt: ago(lastHoursAgo),
  });

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const storage = new StorageNearLimit({
  environmentId,
  name: "production",
  slug: "k3v8q2p4m7x9",
  local: false,
  workspaceId: "org_1",
  workspaceName: "Acme",
  bytes: 8_500_000_000,
  limitBytes: 10_000_000_000,
  readAt: now,
});

const spike = new VolumeSpike({
  workspaceId: "org_1",
  workspaceName: "Acme",
  requests: 5_000,
  previousRequests: 100,
  from: ago(2),
  until: ago(1),
});

const operators = new OperatorListUnreadable({});

describe("the cool-downs", () => {
  test("are six hours for what happened, a day for storage and stuck actions, an hour for states", () => {
    expect(Duration.toHours(cooldownOf("volume-spike"))).toBe(6);
    expect(Duration.toHours(cooldownOf("sign-up-burst"))).toBe(6);
    expect(Duration.toHours(cooldownOf("failure-spike"))).toBe(6);
    expect(Duration.toHours(cooldownOf("reports-not-recorded"))).toBe(6);
    expect(Duration.toHours(cooldownOf("storage"))).toBe(24);
    expect(Duration.toHours(cooldownOf("stuck-action"))).toBe(24);
    expect(Duration.toHours(cooldownOf("operators"))).toBe(1);
    expect(Duration.toHours(cooldownOf("canary"))).toBe(1);
  });

  test("only the operators' list and the canary say when they are over", () => {
    expect(recovers("operators")).toBe(true);
    expect(recovers("canary")).toBe(true);
    expect(recovers("stuck-action")).toBe(false);
    expect(recovers("storage")).toBe(false);
  });
});

describe("plan", () => {
  test("a finding never said is said at once, with no since", () => {
    const { say, recovered, forget } = plan({
      now,
      ran: ["storage"],
      found: [storage],
      entries: [],
    });
    expect(say).toEqual([
      { found: storage, key: `storage:${environmentId}`, since: null },
    ]);
    expect(recovered).toEqual([]);
    expect(forget).toEqual([]);
  });

  test("one still true is quiet within its cool-down, and said again after it with since when", () => {
    const within = entry(`storage:${environmentId}`, "storage", 23);
    expect(
      plan({ now, ran: ["storage"], found: [storage], entries: [within] }).say,
    ).toEqual([]);

    const after = entry(`storage:${environmentId}`, "storage", 24);
    expect(
      plan({ now, ran: ["storage"], found: [storage], entries: [after] }).say,
    ).toEqual([
      { found: storage, key: `storage:${environmentId}`, since: after.firstAt },
    ]);
  });

  test("a state no longer found is over, at once", () => {
    const down = entry("operators", "operators", 0);
    const { say, recovered } = plan({
      now,
      ran: ["operators"],
      found: [],
      entries: [down],
    });
    expect(say).toEqual([]);
    expect(recovered).toEqual([down]);
  });

  test("a spike no longer found is forgotten quietly, but only after its cool-down", () => {
    const recent = entry("volume-spike:workspace:org_1", "volume-spike", 2);
    const old = entry("volume-spike:workspace:org_2", "volume-spike", 6);
    const { recovered, forget } = plan({
      now,
      ran: ["volume-spike"],
      found: [],
      entries: [recent, old],
    });
    expect(recovered).toEqual([]);
    expect(forget).toEqual(["volume-spike:workspace:org_2"]);
  });

  test("a spike that comes back within its cool-down is not said again", () => {
    const recent = entry("volume-spike:workspace:org_1", "volume-spike", 2);
    expect(
      plan({ now, ran: ["volume-spike"], found: [spike], entries: [recent] })
        .say,
    ).toEqual([]);
  });

  test("a check that did not run decides nothing: its findings and entries stay", () => {
    const down = entry("operators", "operators", 3);
    const { say, recovered, forget } = plan({
      now,
      ran: [],
      found: [operators],
      entries: [down],
    });
    expect(say).toEqual([]);
    expect(recovered).toEqual([]);
    expect(forget).toEqual([]);
  });

  test("the same finding found twice in a run is said once", () => {
    expect(
      plan({
        now,
        ran: ["operators"],
        found: [operators, new OperatorListUnreadable({})],
        entries: [],
      }).say,
    ).toHaveLength(1);
  });
});
