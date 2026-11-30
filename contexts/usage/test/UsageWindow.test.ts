/**
 * The windows the control plane offers, as ranges: each ends with the hour
 * or the UTC day `now` falls in, and a range is only ever whole steps.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { UsageRange } from "../src/domain/UsageRange.ts";
import { rangeOf } from "../src/domain/UsageWindow.ts";

const now = DateTime.makeUnsafe("2026-11-30T15:42:10.000Z");
const iso = (range: UsageRange) => [
  DateTime.formatIso(range.from),
  DateTime.formatIso(range.until),
  range.grain,
];

describe("Windows", () => {
  test("24h is the last 24 hours by the hour, the current one included", () => {
    const range = rangeOf("24h", now);
    expect(iso(range)).toEqual([
      "2026-11-29T16:00:00.000Z",
      "2026-11-30T16:00:00.000Z",
      "hour",
    ]);
    expect(range.buckets.length).toBe(24);
  });

  test("7d and 30d are the last UTC days by the day, today included", () => {
    expect(iso(rangeOf("7d", now))).toEqual([
      "2026-11-24T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
      "day",
    ]);
    const month = rangeOf("30d", now);
    expect(iso(month)).toEqual([
      "2026-11-01T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
      "day",
    ]);
    expect(month.buckets.length).toBe(30);
    expect(DateTime.formatIso(month.buckets[29] ?? now)).toBe(
      "2026-11-30T00:00:00.000Z",
    );
  });

  test("the previous range is as long, at the same grain, and ends where it starts", () => {
    expect(iso(rangeOf("24h", now).previous)).toEqual([
      "2026-11-28T16:00:00.000Z",
      "2026-11-29T16:00:00.000Z",
      "hour",
    ]);
    const week = rangeOf("7d", now).previous;
    expect(iso(week)).toEqual([
      "2026-11-17T00:00:00.000Z",
      "2026-11-24T00:00:00.000Z",
      "day",
    ]);
    expect(week.buckets.length).toBe(7);
    expect(iso(rangeOf("30d", now).previous)).toEqual([
      "2026-10-02T00:00:00.000Z",
      "2026-11-01T00:00:00.000Z",
      "day",
    ]);
  });

  test("on the boundary itself, the step that starts then is the newest", () => {
    const midnight = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
    expect(iso(rangeOf("24h", midnight))).toEqual([
      "2026-11-30T01:00:00.000Z",
      "2026-12-01T01:00:00.000Z",
      "hour",
    ]);
    expect(iso(rangeOf("7d", midnight))).toEqual([
      "2026-11-25T00:00:00.000Z",
      "2026-12-02T00:00:00.000Z",
      "day",
    ]);
  });
});

describe("Ranges", () => {
  const at = (text: string) => DateTime.makeUnsafe(text);

  test("start and end on whole steps of their grain", () => {
    expect(
      () =>
        new UsageRange({
          from: at("2026-11-30T10:30:00Z"),
          until: at("2026-11-30T12:00:00Z"),
          grain: "hour",
        }),
    ).toThrow();
    expect(
      () =>
        new UsageRange({
          from: at("2026-11-30T10:00:00Z"),
          until: at("2026-11-30T12:00:00Z"),
          grain: "day",
        }),
    ).toThrow();
    expect(
      new UsageRange({
        from: at("2026-11-30T00:00:00Z"),
        until: at("2026-12-01T00:00:00Z"),
        grain: "hour",
      }).buckets.length,
    ).toBe(24);
  });

  test("end after they start, and hold a bounded number of steps", () => {
    expect(
      () =>
        new UsageRange({
          from: at("2026-11-30T10:00:00Z"),
          until: at("2026-11-30T10:00:00Z"),
          grain: "hour",
        }),
    ).toThrow();
    expect(
      () =>
        new UsageRange({
          from: at("2020-01-01T00:00:00Z"),
          until: at("2026-01-01T00:00:00Z"),
          grain: "hour",
        }),
    ).toThrow();
  });
});
