/**
 * The rules of the scheduled checks, each at its threshold and either side
 * of it: a burst of sign-ups, a spike of webhooks (and the floor that keeps
 * small numbers from being one), failing attempts, storage near the limit,
 * a stuck operator action, and usage reports not recorded in an hour. And
 * the windows the checks and the digest count over, and a spike's key,
 * which never mistakes a workspace for the group with none.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as Checks from "../src/domain/Checks.ts";
import {
  checkOf,
  FailureSpike,
  keyOf,
  SignUpBurst,
  VolumeSpike,
} from "../src/domain/Found.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("windows", () => {
  test("the hourly checks count the whole hour before the one they run in", () => {
    const hour = Checks.lastHour(at("2026-12-01T10:10:42Z"));
    expect(DateTime.formatIso(hour.from)).toBe("2026-12-01T09:00:00.000Z");
    expect(DateTime.formatIso(hour.until)).toBe("2026-12-01T10:00:00.000Z");
  });

  test("the digest covers the 24 hours to the start of its hour", () => {
    const day = Checks.lastDay(at("2026-12-01T08:10:00Z"));
    expect(DateTime.formatIso(day.from)).toBe("2026-11-30T08:00:00.000Z");
    expect(DateTime.formatIso(day.until)).toBe("2026-12-01T08:00:00.000Z");
  });
});

describe("sign-up bursts", () => {
  test("five from one domain in an hour is a burst, four is not", () => {
    expect(Checks.signUpBurstAtLeast).toBe(5);
    expect(Checks.isSignUpBurst(5)).toBe(true);
    expect(Checks.isSignUpBurst(4)).toBe(false);
  });

  test("each domain is a thing of its own to say", () => {
    const hour = Checks.lastHour(at("2026-12-01T10:10:00Z"));
    const burst = new SignUpBurst({ domain: "example.com", count: 6, ...hour });
    expect(keyOf(burst)).toBe("sign-up-burst:example.com");
    expect(checkOf(burst)).toBe("sign-up-burst");
  });
});

describe("a spike's workspace", () => {
  test("is kept apart from the group with no workspace, whatever its identifier", () => {
    const hour = Checks.lastHour(at("2026-12-01T10:10:00Z"));
    const volume = (workspaceId: string | null) =>
      new VolumeSpike({
        workspaceId,
        workspaceName: null,
        requests: 5_000,
        previousRequests: 100,
        ...hour,
      });
    const failures = (workspaceId: string | null) =>
      new FailureSpike({
        workspaceId,
        workspaceName: null,
        attempts: 100,
        failedAttempts: 90,
        ...hour,
      });
    expect(keyOf(volume("org_1"))).toBe("volume-spike:workspace:org_1");
    expect(keyOf(volume(null))).toBe("volume-spike:none");
    expect(keyOf(volume("none"))).not.toBe(keyOf(volume(null)));
    expect(keyOf(failures("none"))).not.toBe(keyOf(failures(null)));
  });
});

describe("volume spikes", () => {
  test("five times the hour before, and at least a thousand, is a spike", () => {
    expect(
      Checks.isVolumeSpike({ requests: 1_000, previousRequests: 200 }),
    ).toBe(true);
    expect(
      Checks.isVolumeSpike({ requests: 1_000, previousRequests: 201 }),
    ).toBe(false);
  });

  test("a jump of small numbers is not, however many times over", () => {
    expect(Checks.isVolumeSpike({ requests: 5, previousRequests: 1 })).toBe(
      false,
    );
    expect(Checks.isVolumeSpike({ requests: 999, previousRequests: 0 })).toBe(
      false,
    );
  });

  test("a thousand out of nowhere is", () => {
    expect(Checks.isVolumeSpike({ requests: 1_000, previousRequests: 0 })).toBe(
      true,
    );
  });
});

describe("failing attempts", () => {
  test("an attempt failed when it did not deliver: every attempt less the deliveries delivered", () => {
    const meters = { attempts: 80, relay_attempts: 40, delivered: 30 };
    expect(Checks.allAttempts(meters)).toBe(120);
    expect(Checks.failedAttempts(meters)).toBe(90);
    expect(Checks.failedAttempts({ delivered: 3 })).toBe(0);
  });

  test("half of at least a hundred attempts failing is a spike", () => {
    expect(Checks.isFailureSpike({ attempts: 100, delivered: 50 })).toBe(true);
    expect(Checks.isFailureSpike({ attempts: 100, delivered: 51 })).toBe(false);
  });

  test("a handful of attempts all failing is not", () => {
    expect(Checks.isFailureSpike({ attempts: 99, delivered: 0 })).toBe(false);
  });

  test("a machine's attempts count as the dispatcher's do", () => {
    expect(
      Checks.isFailureSpike({ attempts: 20, relay_attempts: 80, delivered: 0 }),
    ).toBe(true);
  });
});

describe("storage", () => {
  test("80% of the limit is near it", () => {
    expect(Checks.isNearStorageLimit(8_000_000_000, 10_000_000_000)).toBe(true);
    expect(Checks.isNearStorageLimit(7_999_999_999, 10_000_000_000)).toBe(
      false,
    );
  });
});

describe("stuck operator actions", () => {
  const now = at("2026-12-01T10:10:00Z");

  test("still started more than ten minutes after it began is stuck", () => {
    expect(
      Checks.isStuck(now, {
        outcome: "started",
        at: at("2026-12-01T09:59:59Z"),
      }),
    ).toBe(true);
    expect(
      Checks.isStuck(now, {
        outcome: "started",
        at: at("2026-12-01T10:00:00Z"),
      }),
    ).toBe(false);
  });

  test("an action that ended is never stuck", () => {
    expect(
      Checks.isStuck(now, {
        outcome: "failed",
        at: at("2026-12-01T09:00:00Z"),
      }),
    ).toBe(false);
  });

  test("one older than a day is left to the Log", () => {
    expect(
      Checks.isStuck(now, {
        outcome: "started",
        at: at("2026-11-30T10:09:59Z"),
      }),
    ).toBe(false);
  });
});

describe("usage reports not recorded", () => {
  const hour = Checks.lastHour(at("2026-12-01T10:10:00Z"));
  const letter = (
    iso: string,
    reason: string,
    environmentId: string | null,
  ) => ({
    at: at(iso),
    reason,
    environmentId,
  });

  test("counts the hour's by reason, most first, and the environments they came from", () => {
    const found = Checks.reportsNotRecorded(
      hour,
      [
        letter("2026-12-01T10:01:00Z", "after the hour", "env_a"),
        letter("2026-12-01T09:50:00Z", "does not decode", null),
        letter("2026-12-01T09:40:00Z", "the queue gave up", "env_a"),
        letter("2026-12-01T09:30:00Z", "the queue gave up", "env_b"),
        letter("2026-12-01T08:59:59Z", "before the hour", "env_c"),
      ],
      100,
    );
    expect(found?.count).toBe(3);
    expect(found?.more).toBe(false);
    expect(found?.environments).toBe(2);
    expect(found?.reasons).toEqual([
      { reason: "the queue gave up", count: 2 },
      { reason: "does not decode", count: 1 },
    ]);
  });

  test("none in the hour is nothing to say", () => {
    expect(
      Checks.reportsNotRecorded(
        hour,
        [letter("2026-12-01T08:00:00Z", "old", null)],
        100,
      ),
    ).toBeNull();
  });

  test("when every one read is in the hour, there may be more", () => {
    const found = Checks.reportsNotRecorded(
      hour,
      [
        letter("2026-12-01T09:50:00Z", "x", null),
        letter("2026-12-01T09:40:00Z", "x", null),
      ],
      2,
    );
    expect(found?.more).toBe(true);
  });

  test("letters after the hour filling the read still leave there may be more", () => {
    const found = Checks.reportsNotRecorded(
      hour,
      [
        letter("2026-12-01T10:05:00Z", "after the hour", null),
        letter("2026-12-01T09:50:00Z", "x", null),
        letter("2026-12-01T09:40:00Z", "x", null),
      ],
      3,
    );
    expect(found?.count).toBe(2);
    expect(found?.more).toBe(true);
  });
});
