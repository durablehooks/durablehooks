/**
 * Usage as the control plane says it, as plain functions: a meter read
 * out of the ledger's record, the share failed, a figure against the
 * window before, a window in words, and a database against its limit.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as Usage from "../../src/admin/domain/Usage.ts";
import { chartCeiling, chartShare } from "../../src/ui/chart.ts";

describe("Usage", () => {
  test("a meter the ledger left out is a count of nothing", () => {
    const meters = { requests: 12, delivered: 9, failed: 1, relay_attempts: 2 };
    expect(Usage.received(meters)).toBe(12);
    expect(Usage.meter(meters, "attempts")).toBe(0);
    expect(Usage.attempts(meters)).toBe(2);
    expect(Usage.attempts({ attempts: 5, relay_attempts: 2 })).toBe(7);
    expect(Usage.relayAttempts(meters)).toBe(2);
    expect(Usage.settled(meters)).toBe(10);
    // Held webhooks are counted apart from those received.
    expect(Usage.held(meters)).toBe(0);
    expect(Usage.held({ requests: 2, requests_rejected: 5 })).toBe(5);
    expect(Usage.received({ requests: 2, requests_rejected: 5 })).toBe(2);
    expect(Usage.isEmpty({})).toBe(true);
    expect(Usage.isEmpty(meters)).toBe(false);
  });

  test("the share failed is of what settled, and there is none of nothing", () => {
    expect(Usage.shareFailed({ delivered: 9, failed: 1 })).toBe("10.0%");
    expect(Usage.shareFailed({ delivered: 9 })).toBe("0.0%");
    expect(Usage.shareFailed({ failed: 3 })).toBe("100%");
    expect(Usage.shareFailed({ requests: 4 })).toBeNull();
  });

  test("a figure is said against the window before, honestly", () => {
    const before = "the day before";
    const said = (now: number, was: number) =>
      Usage.comparisonText(Usage.compare(now, was), before);
    expect(said(0, 0)).toBe("None in the day before either");
    expect(said(5, 0)).toBe("None in the day before");
    expect(said(5, 5)).toBe("The same as the day before");
    expect(said(150, 100)).toBe("+50.0% on the day before");
    expect(said(50, 100)).toBe("-50.0% on the day before");
    expect(said(0, 100)).toBe("-100.0% on the day before");

    // Under a figure, the change alone, and nothing for nothing either time.
    const short = (now: number, was: number) =>
      Usage.comparisonShort(Usage.compare(now, was));
    expect(short(0, 0)).toBeNull();
    expect(short(5, 0)).toBe("New");
    expect(short(5, 5)).toBe("No change");
    expect(short(150, 100)).toBe("+50.0%");
    expect(short(50, 100)).toBe("-50.0%");

    expect(Usage.directionOf(Usage.compare(5, 0))).toBe("up");
    expect(Usage.directionOf(Usage.compare(5, 5))).toBe("flat");
    expect(Usage.directionOf(Usage.compare(0, 0))).toBe("flat");
    expect(Usage.directionOf(Usage.compare(1, 5))).toBe("down");
  });

  test("each window has its words, and its steps their labels", () => {
    expect(Usage.windows.map((each) => each.window)).toEqual([
      "24h",
      "7d",
      "30d",
    ]);
    expect(Usage.wordsOf("7d")).toMatchObject({
      over: "the last 7 days",
      before: "the week before",
      step: "day",
    });
    const start = DateTime.makeUnsafe("2026-11-27T15:00:00Z");
    expect(Usage.stepLabel("hour", start)).toBe("15:00");
    expect(Usage.stepLabel("day", start)).toBe("27 Nov");
  });

  test("a database is measured against the limit, and warns near it", () => {
    const limit = Usage.storageLimitBytes;
    expect(limit).toBe(10_000_000_000);
    expect(Usage.storageShare(2_500_000_000, limit)).toBe(0.25);
    expect(Usage.storageShare(5, 0)).toBe(0);
    expect(Usage.storageTone(0.5)).toBe("default");
    expect(Usage.storageTone(0.8)).toBe("warning");
    expect(Usage.storageTone(0.97)).toBe("destructive");
    expect(Usage.storageText(48_200_000, limit)).toBe("48.2 MB of 10 GB");
    expect(Usage.storagePercent(8_600_000_000, limit)).toBe("86.0%");
    expect(Usage.storagePercent(290_816, limit)).toBe("under 0.1%");
    expect(Usage.storagePercent(0, limit)).toBe("0.0%");
  });

  test("a chart's axis is a round number at or above its tallest bar", () => {
    expect(chartCeiling(0)).toBe(4);
    expect(chartCeiling(7)).toBe(10);
    expect(chartCeiling(31)).toBe(40);
    expect(chartCeiling(460)).toBe(500);
    expect(chartShare(25, 100)).toBe("25.00%");
  });
});
