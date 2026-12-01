import { describe, expect, test } from "bun:test";
import { Activity } from "@durablehooks/delivery/application/Activity";
import { DateTime } from "effect";
import * as ActivityFormat from "../src/ActivityFormat.ts";

const activity = (
  overrides: Partial<ConstructorParameters<typeof Activity>[0]> = {},
) =>
  new Activity({
    window: "24h",
    from: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
    until: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
    stepMillis: 3_600_000,
    received: 12_482,
    receivedBefore: 11_547,
    delivered: 13_904,
    failed: 37,
    retried: 0,
    pending: 3,
    responseMillis: { median: 142, p95: 611 },
    steps: [],
    sources: [
      {
        source: "stripe",
        received: 8214,
        delivered: 9000,
        failed: 0,
        retried: 0,
      },
      { source: null, received: 2, delivered: 0, failed: 0, retried: 0 },
    ],
    destinations: [
      { destination: "user-sync", delivered: 1075, failed: 37, retried: 0 },
    ],
    ...overrides,
  });

describe("ActivityFormat", () => {
  test("states the window, its counts, then sources and destinations", () => {
    expect(ActivityFormat.summary(activity())).toBe(
      [
        "The last 24 hours, to 2026-11-28T12:00:00.000Z",
        "",
        "  received   12,482  (11,547 in the 24 hours before)",
        "  delivered  13,904",
        "  failed     37",
        "  retried    0       (attempts that failed, to be tried again)",
        "  pending    3       (now)",
        "  response   142 ms median, 611 ms p95",
        "",
        "Sources",
        "  stripe  8,214 received  9,000 delivered  0 failed  0 retried",
        "  (none)  2 received      0 delivered      0 failed  0 retried",
        "",
        "Destinations",
        "  user-sync  1,075 delivered  37 failed  0 retried",
      ].join("\n"),
    );
  });

  test("counts the attempts retried, in all and by destination", () => {
    const text = ActivityFormat.summary(
      activity({
        retried: 14,
        destinations: [
          { destination: "user-sync", delivered: 1075, failed: 37, retried: 9 },
          { destination: "crm", delivered: 0, failed: 0, retried: 5 },
        ],
      }),
    );

    expect(text).toContain(
      "  retried    14      (attempts that failed, to be tried again)",
    );
    expect(text.split("\n").slice(-3)).toEqual([
      "Destinations",
      "  user-sync  1,075 delivered  37 failed  9 retried",
      "  crm        0 delivered      0 failed   5 retried",
    ]);
  });

  test("says nothing of sources, destinations or response when there are none", () => {
    const text = ActivityFormat.summary(
      activity({
        window: "1h",
        responseMillis: null,
        sources: [],
        destinations: [],
      }),
    );

    expect(text).toContain("The last hour, to");
    expect(text).toContain("response   -");
    expect(text).not.toContain("Sources");
    expect(text).not.toContain("Destinations");
  });

  test("shows held webhooks beside those received, and by source, only when there were some", () => {
    const text = ActivityFormat.summary(
      activity({
        held: 14,
        sources: [
          {
            source: "stripe",
            received: 8214,
            held: 14,
            delivered: 9000,
            failed: 0,
            retried: 0,
          },
          {
            source: null,
            received: 2,
            held: 0,
            delivered: 0,
            failed: 0,
            retried: 0,
          },
        ],
      }),
    );
    expect(text).toContain(
      "  held       14      (of those received: failed verification, not delivered)",
    );
    expect(text).toContain(
      "  stripe  8,214 received  14 held  9,000 delivered  0 failed  0 retried",
    );
    expect(text).toContain(
      "  (none)  2 received      0 held   0 delivered      0 failed  0 retried",
    );
    expect(ActivityFormat.summary(activity())).not.toContain("held");
  });
});
