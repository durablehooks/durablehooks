/**
 * How a destination stands on the Overview, and what its banner says: pure
 * functions of what the activity says of it and the time.
 */
import { describe, expect, test } from "bun:test";
import type {
  DestinationActivity,
  LastAttempt,
} from "@durablehooks/delivery/application/Activity";
import { DateTime } from "effect";
import * as DestinationHealth from "../../src/app/domain/DestinationHealth.ts";
import { now } from "./fixtures.ts";

const at = (text: string) => DateTime.makeUnsafe(text);

const answered = (status: number): LastAttempt => ({
  at: at("2026-11-27T11:58:00Z"),
  durationMillis: 12,
  outcome: "Responded",
  status,
});

/** Unless said, every delivery the window saw fail is failed still. */
const destination = (
  overrides: Partial<DestinationActivity> = {},
): DestinationActivity => ({
  destination: "billing",
  delivered: 0,
  failed: 0,
  retried: 0,
  pending: 0,
  retrying: 0,
  nextAttemptAt: null,
  lastAttempt: null,
  ...overrides,
  stillFailed:
    overrides.stillFailed === undefined
      ? (overrides.failed ?? 0)
      : overrides.stillFailed,
});

describe("DestinationHealth.of", () => {
  test.each<[string, Partial<DestinationActivity>, DestinationHealth.State]>([
    [
      "retrying, and its last attempt a 503",
      { retrying: 12, lastAttempt: answered(503) },
      "Failing",
    ],
    [
      "retrying, last attempt timed out",
      {
        retrying: 1,
        lastAttempt: { ...answered(0), outcome: "TimedOut", status: null },
      },
      "Failing",
    ],
    [
      "retrying, last attempt not known",
      { retrying: 1, lastAttempt: null },
      "Failing",
    ],
    [
      "retrying and some failed, its last attempt a 500",
      { retrying: 2, failed: 3, lastAttempt: answered(500) },
      "Failing",
    ],
    [
      "failed in the window, nothing retrying",
      { failed: 3, delivered: 40, lastAttempt: answered(500) },
      "Failed",
    ],
    [
      "failed in the window, and it answers again",
      { failed: 3, delivered: 40, lastAttempt: answered(200) },
      "Failed",
    ],
    [
      "failed in the window, every one replayed and delivered since",
      { failed: 1, stillFailed: 0, delivered: 1, lastAttempt: answered(200) },
      "Healthy",
    ],
    [
      "failed in the window, one of three failed still",
      { failed: 3, stillFailed: 1, delivered: 2, lastAttempt: answered(200) },
      "Failed",
    ],
    [
      "failed in the window, replayed, and retrying again",
      {
        failed: 1,
        stillFailed: 0,
        retrying: 1,
        lastAttempt: answered(500),
      },
      "Failing",
    ],
    [
      "failed in the window, what is failed still not known",
      {
        failed: 2,
        stillFailed: null,
        delivered: 2,
        lastAttempt: answered(200),
      },
      "Failed",
    ],
    [
      "retrying, but its last attempt a 200: coming back",
      { retrying: 4, delivered: 10, lastAttempt: answered(200) },
      "Retrying",
    ],
    [
      "delivered, nothing failed or waiting",
      { delivered: 18, lastAttempt: answered(204) },
      "Healthy",
    ],
    [
      "attempts retried in the window, all delivered since",
      { delivered: 18, retried: 3, lastAttempt: answered(200) },
      "Healthy",
    ],
    ["nothing in the window", { lastAttempt: answered(200) }, "Idle"],
  ])("%s", (_, overrides, state) => {
    expect(DestinationHealth.of(destination(overrides))).toBe(state);
  });

  // Not every pending delivery was read: nothing retrying counted is not
  // nothing retrying.
  test.each<[string, Partial<DestinationActivity>, DestinationHealth.State]>([
    [
      "none counted retrying, its last attempt a 503",
      { delivered: 18, lastAttempt: answered(503) },
      "Unknown",
    ],
    ["none counted retrying, no attempt known", {}, "Unknown"],
    [
      "none counted retrying, its last attempt a 200",
      { delivered: 18, lastAttempt: answered(200) },
      "Healthy",
    ],
    [
      "retrying counted, its last attempt a 503",
      { retrying: 3, lastAttempt: answered(503) },
      "Failing",
    ],
    [
      "failed in the window",
      { failed: 2, lastAttempt: answered(503) },
      "Failed",
    ],
  ])("with more pending than read: %s", (_, overrides, state) => {
    expect(DestinationHealth.of(destination(overrides), true)).toBe(state);
  });

  test("only Failing and Failed need a person", () => {
    expect(
      (
        ["Failing", "Failed", "Retrying", "Unknown", "Healthy", "Idle"] as const
      ).filter(DestinationHealth.needsPerson),
    ).toEqual(["Failing", "Failed"]);
  });

  test("ordered puts the most in need first, otherwise as given", () => {
    const list = [
      destination({ destination: "a", delivered: 1 }),
      destination({ destination: "b", failed: 1 }),
      destination({ destination: "c", delivered: 2 }),
      destination({ destination: "d", retrying: 1 }),
    ];
    expect(
      DestinationHealth.ordered(list).map((each) => each.destination),
    ).toEqual(["d", "b", "a", "c"]);
  });
});

describe("DestinationHealth's words", () => {
  test("a last answer: a status and HTTP's words, or what happened", () => {
    expect(DestinationHealth.answer(answered(503))).toEqual({
      code: "503",
      text: "Service Unavailable",
    });
    expect(
      DestinationHealth.answer({
        ...answered(0),
        outcome: "Unreachable",
        status: null,
      }),
    ).toEqual({ code: null, text: "Could not connect" });
  });

  test("the line the map gives it: delivered of what was owed, and the last answer", () => {
    expect(
      DestinationHealth.mapLine(
        destination({ retrying: 12, lastAttempt: answered(503) }),
      ),
    ).toBe("0 of 12 delivered · last answer 503");
    expect(
      DestinationHealth.mapLine(
        destination({ delivered: 18, lastAttempt: answered(200) }),
      ),
    ).toBe("18 of 18 delivered · last answer 200");
    expect(
      DestinationHealth.mapLine(
        destination({
          lastAttempt: { ...answered(0), outcome: "TimedOut", status: null },
        }),
      ),
    ).toBe("last answer timed out");
    expect(DestinationHealth.mapLine(destination())).toBe(
      "Nothing sent to it yet",
    );
  });

  test("a destination the activity says nothing of stands as Idle, unless not every pending delivery was read", () => {
    const quiet = DestinationHealth.quiet("audit");
    expect(quiet.destination).toBe("audit");
    expect(DestinationHealth.of(quiet)).toBe("Idle");
    expect(DestinationHealth.label(DestinationHealth.of(quiet))).toBe(
      "No deliveries",
    );
    expect(DestinationHealth.of(quiet, true)).toBe("Unknown");
    expect(DestinationHealth.explain("Unknown")).toMatch(
      /too many deliveries pending to tell/,
    );
  });

  test("delivered of everything counted and waiting", () => {
    expect(
      DestinationHealth.deliveredOf(
        destination({ delivered: 18, failed: 2, pending: 10, retrying: 10 }),
      ),
    ).toEqual({ delivered: 18, of: 30 });
    // One queued and not yet tried is owed too.
    expect(
      DestinationHealth.deliveredOf(destination({ delivered: 18, pending: 1 })),
    ).toEqual({ delivered: 18, of: 19 });
    expect(
      DestinationHealth.mapLine(
        destination({ delivered: 18, pending: 1, lastAttempt: answered(200) }),
      ),
    ).toBe("18 of 19 delivered · last answer 200");
    // An answer from before pending was counted: the retrying alone.
    expect(
      DestinationHealth.deliveredOf(destination({ delivered: 1, retrying: 2 })),
    ).toEqual({ delivered: 1, of: 3 });
  });

  test("a failure replayed and delivered is counted once, delivered", () => {
    // Failed, then replayed and delivered: one delivery, all of it
    // delivered.
    const recovered = destination({
      delivered: 1,
      failed: 1,
      stillFailed: 0,
      lastAttempt: answered(200),
    });
    expect(DestinationHealth.deliveredOf(recovered)).toEqual({
      delivered: 1,
      of: 1,
    });
    expect(DestinationHealth.mapLine(recovered)).toBe(
      "1 of 1 delivered · last answer 200",
    );
    // Not known: no whole, since the window's failures would count the
    // replayed one twice.
    const unknown = { ...recovered, stillFailed: null };
    expect(DestinationHealth.deliveredOf(unknown)).toEqual({
      delivered: 1,
      of: null,
    });
    expect(DestinationHealth.mapLine(unknown)).toBe(
      "1 delivered · last answer 200",
    );
  });

  test("the next attempt, ahead or due", () => {
    expect(DestinationHealth.nextAttempt(now, at("2026-11-27T12:02:00Z"))).toBe(
      "in 2 min",
    );
    expect(DestinationHealth.nextAttempt(now, at("2026-11-27T11:59:00Z"))).toBe(
      "now",
    );
  });

  test("a failing destination's banner", () => {
    expect(
      DestinationHealth.alertOf(
        destination({
          pending: 1,
          retrying: 1,
          failed: 2,
          nextAttemptAt: at("2026-11-27T12:02:00Z"),
          lastAttempt: answered(503),
        }),
        now,
      ),
    ).toEqual({
      title: "billing is failing",
      text: "503 Service Unavailable · 2m ago · 1 retrying · next attempt in 2 min · 2 failed, not retried",
      actions: [
        { label: "View 1 delivery", status: "pending", destination: "billing" },
        { label: "View 2 failed", status: "failed", destination: "billing" },
      ],
    });
  });

  test("a failing destination's link counts every pending delivery it opens, unless not all were read", () => {
    const failing = destination({
      pending: 5,
      retrying: 2,
      lastAttempt: answered(503),
    });
    expect(DestinationHealth.alertOf(failing, now)?.actions[0]).toEqual({
      label: "View 5 deliveries",
      status: "pending",
      destination: "billing",
    });
    expect(DestinationHealth.alertOf(failing, now, true)?.actions[0]).toEqual({
      label: "View pending deliveries",
      status: "pending",
      destination: "billing",
    });
  });

  test("a failed destination's banner says what it answers now", () => {
    const failed = (last: LastAttempt) =>
      DestinationHealth.alertOf(
        destination({ failed: 1, lastAttempt: last }),
        now,
      );
    expect(failed(answered(500))?.text).toBe(
      "500 Internal Server Error · 2m ago · 1 failed, not retried",
    );
    expect(failed(answered(200))?.text).toBe(
      "200 OK · 2m ago · 1 failed, not retried",
    );
    expect(failed(answered(200))?.title).toBe("A delivery to billing failed");
    // Nothing retrying: no link to what waits.
    expect(failed(answered(200))?.actions).toEqual([
      { label: "View 1 failed", status: "failed", destination: "billing" },
    ]);
  });

  test("a failed destination's banner says what still waits on it", () => {
    // It answers again, so it is not failing, but some of its deliveries
    // are still retrying.
    const failed = destination({
      failed: 6,
      pending: 3,
      retrying: 2,
      nextAttemptAt: at("2026-11-27T12:02:00Z"),
      lastAttempt: answered(200),
    });
    expect(DestinationHealth.of(failed)).toBe("Failed");
    expect(DestinationHealth.alertOf(failed, now)).toEqual({
      title: "Deliveries to billing failed",
      text: "200 OK · 2m ago · 2 retrying · next attempt in 2 min · 6 failed, not retried",
      actions: [
        {
          label: "View 3 deliveries",
          status: "pending",
          destination: "billing",
        },
        { label: "View 6 failed", status: "failed", destination: "billing" },
      ],
    });
    expect(DestinationHealth.alertOf(failed, now, true)?.actions[0]).toEqual({
      label: "View pending deliveries",
      status: "pending",
      destination: "billing",
    });
  });

  test("a failed destination's banner counts what is failed still, not what was replayed", () => {
    // Three failed; one was replayed and delivered, one replayed and
    // failed again.
    const failed = destination({
      delivered: 1,
      failed: 4,
      stillFailed: 2,
      lastAttempt: answered(200),
    });
    expect(DestinationHealth.alertOf(failed, now)).toEqual({
      title: "Deliveries to billing failed",
      text: "200 OK · 2m ago · 2 failed, not retried",
      actions: [
        { label: "View 2 failed", status: "failed", destination: "billing" },
      ],
    });
    expect(
      DestinationHealth.alertOf({ ...failed, stillFailed: 1 }, now)?.title,
    ).toBe("A delivery to billing failed");
  });

  test("when what is failed still is not known, a banner says what the window saw fail, and counts nothing as failed now", () => {
    const unknown = destination({
      delivered: 1,
      failed: 4,
      stillFailed: null,
      lastAttempt: answered(200),
    });
    expect(
      DestinationHealth.alertOf(unknown, now, false, "the last hour"),
    ).toEqual({
      title: "Deliveries to billing failed",
      text: "200 OK · 2m ago · 4 failed in the last hour",
      actions: [
        {
          label: "View failed deliveries",
          status: "failed",
          destination: "billing",
        },
      ],
    });
    // Nothing failed in the window: nothing needs a person, known or not.
    expect(
      DestinationHealth.alertOf(
        destination({
          delivered: 2,
          failed: 0,
          stillFailed: null,
          lastAttempt: answered(200),
        }),
        now,
      ),
    ).toBeUndefined();
  });

  test("no banner for a destination that needs nobody", () => {
    expect(
      DestinationHealth.alertOf(
        destination({ retrying: 3, lastAttempt: answered(200) }),
        now,
      ),
    ).toBeUndefined();
    // Every failure replayed and delivered.
    expect(
      DestinationHealth.alertOf(
        destination({
          delivered: 1,
          failed: 1,
          stillFailed: 0,
          lastAttempt: answered(200),
        }),
        now,
      ),
    ).toBeUndefined();
  });

  test("several destinations in one banner", () => {
    const down = (name: string) =>
      destination({
        destination: name,
        retrying: 2,
        lastAttempt: answered(502),
      });
    const alert = DestinationHealth.alertOfSeveral([
      down("billing"),
      down("crm"),
      down("audit"),
      destination({ destination: "search", failed: 4 }),
    ]);
    expect(alert.title).toBe("4 destinations need attention");
    expect(alert.text).toBe("billing, crm and 2 more");
    // The links open every destination's pending and failed deliveries,
    // so they count nothing.
    expect(alert.actions).toEqual([
      {
        label: "View pending deliveries",
        status: "pending",
        destination: null,
      },
      { label: "View failed deliveries", status: "failed", destination: null },
    ]);
  });

  test("several failed destinations link to what waits only when some of it is retrying", () => {
    const failed = (name: string, retrying: number) =>
      destination({
        destination: name,
        failed: 3,
        retrying,
        lastAttempt: answered(200),
      });
    const pending: DestinationHealth.Action = {
      label: "View pending deliveries",
      status: "pending",
      destination: null,
    };
    const lost: DestinationHealth.Action = {
      label: "View failed deliveries",
      status: "failed",
      destination: null,
    };
    expect(
      DestinationHealth.alertOfSeveral([
        failed("billing", 0),
        failed("crm", 0),
        failed("audit", 0),
      ]).actions,
    ).toEqual([lost]);
    expect(
      DestinationHealth.alertOfSeveral([
        failed("billing", 0),
        failed("crm", 2),
        failed("audit", 0),
      ]).actions,
    ).toEqual([pending, lost]);
  });
});
