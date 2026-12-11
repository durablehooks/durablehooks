/**
 * A period is the calendar month in UTC a moment falls in, its end the
 * start of the next: across a year's end, a leap February, and the first
 * and last moments of a month.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { BillingPeriod } from "../src/domain/BillingPeriod.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const bounds = (period: BillingPeriod) => [
  DateTime.formatIso(period.start),
  DateTime.formatIso(period.end),
];

describe("BillingPeriod", () => {
  test("is the calendar month in UTC containing a moment", () => {
    expect(
      bounds(BillingPeriod.containing(at("2026-12-11T15:30:00Z"))),
    ).toEqual(["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
    expect(
      bounds(BillingPeriod.containing(at("2028-02-29T23:59:59.999Z"))),
    ).toEqual(["2028-02-01T00:00:00.000Z", "2028-03-01T00:00:00.000Z"]);
  });

  test("starts at its first moment and ends before the next month's", () => {
    const period = BillingPeriod.containing(at("2026-11-01T00:00:00Z"));

    expect(bounds(period)).toEqual([
      "2026-11-01T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
    ]);
    expect(period.contains(at("2026-11-01T00:00:00Z"))).toBe(true);
    expect(period.contains(at("2026-11-30T23:59:59.999Z"))).toBe(true);
    expect(period.contains(at("2026-12-01T00:00:00Z"))).toBe(false);
    expect(period.contains(at("2026-10-31T23:59:59.999Z"))).toBe(false);
  });
});
