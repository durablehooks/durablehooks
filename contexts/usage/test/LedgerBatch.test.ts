/**
 * How a batch of reports is worked out before it is written: the newest
 * version of each hour whatever the order, the days to roll up again, one
 * note per environment, and what each environment is told is settled.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import { LedgerBatch } from "../src/domain/LedgerBatch.ts";
import { HourTotals, UsageReport } from "../src/domain/UsageReport.ts";

const acme = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T1");
const globex = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T2");
const at = (text: string) => DateTime.makeUnsafe(text);
const iso = DateTime.formatIso;

const report = (
  environmentId: EnvironmentId,
  sentAt: string,
  hours: ReadonlyArray<readonly [string, number, Record<string, number>]>,
  options: { storageBytes?: number; final?: boolean } = {},
) =>
  new UsageReport({
    environmentId,
    sentAt: at(sentAt),
    hours: hours.map(
      ([hour, version, meters]) =>
        new HourTotals({ hour: at(hour), version, meters }),
    ),
    storageBytes: options.storageBytes ?? null,
    final: options.final ?? false,
  });

describe("A batch", () => {
  test("keeps the highest version of each hour, whatever the order", () => {
    const batch = LedgerBatch.of([
      report(acme, "2026-11-30T12:10:00Z", [
        ["2026-11-30T12:00:00Z", 5, { requests: 9 }],
      ]),
      report(acme, "2026-11-30T12:05:00Z", [
        ["2026-11-30T11:00:00Z", 2, { requests: 1 }],
        ["2026-11-30T12:00:00Z", 3, { requests: 5 }],
      ]),
    ]);
    expect(
      batch.hours.map((hour) => [iso(hour.hour), hour.version, hour.meters]),
    ).toEqual([
      ["2026-11-30T11:00:00.000Z", 2, { requests: 1 }],
      ["2026-11-30T12:00:00.000Z", 5, { requests: 9 }],
    ]);
    expect(
      batch.settlements.map((settlement) =>
        settlement.hours.map((hour) => [iso(hour.hour), hour.version]),
      ),
    ).toEqual([
      [
        ["2026-11-30T11:00:00.000Z", 2],
        ["2026-11-30T12:00:00.000Z", 5],
      ],
    ]);
  });

  test("names each day its hours fall in once", () => {
    const batch = LedgerBatch.of([
      report(acme, "2026-11-30T01:00:00Z", [
        ["2026-11-29T23:00:00Z", 1, { requests: 1 }],
        ["2026-11-30T00:00:00Z", 1, { requests: 1 }],
        ["2026-11-30T01:00:00Z", 1, { requests: 1 }],
      ]),
      report(globex, "2026-11-30T01:00:00Z", [
        ["2026-11-30T00:00:00Z", 1, { requests: 1 }],
      ]),
    ]);
    expect(batch.days.map((day) => [day.environmentId, iso(day.day)])).toEqual([
      [acme, "2026-11-29T00:00:00.000Z"],
      [acme, "2026-11-30T00:00:00.000Z"],
      [globex, "2026-11-30T00:00:00.000Z"],
    ]);
  });

  test("notes each environment once: its first and last report, newest reading, final", () => {
    const batch = LedgerBatch.of([
      report(acme, "2026-11-30T12:10:00Z", [], { storageBytes: 300 }),
      report(acme, "2026-11-30T12:20:00Z", []),
      report(acme, "2026-11-30T12:05:00Z", [], { storageBytes: 900 }),
      report(acme, "2026-11-30T12:15:00Z", [], { final: true }),
      report(globex, "2026-11-29T23:50:00Z", [], { storageBytes: 10 }),
      report(globex, "2026-11-30T00:10:00Z", [], { storageBytes: 20 }),
    ]);
    expect(batch.environmentIds).toEqual([acme, globex]);
    const [acmeNote, globexNote] = batch.notes;
    expect(iso(acmeNote?.firstSentAt ?? at("2000-01-01"))).toBe(
      "2026-11-30T12:05:00.000Z",
    );
    expect(iso(acmeNote?.lastSentAt ?? at("2000-01-01"))).toBe(
      "2026-11-30T12:20:00.000Z",
    );
    expect(acmeNote?.storage?.bytes).toBe(300);
    expect(iso(acmeNote?.finalAt ?? at("2000-01-01"))).toBe(
      "2026-11-30T12:15:00.000Z",
    );
    expect(globexNote?.storage?.bytes).toBe(20);
    expect(globexNote?.finalAt).toBeNull();
    // Each day keeps its largest reading.
    expect(
      batch.storageDays.map((day) => [
        day.environmentId,
        iso(day.day),
        day.bytes,
      ]),
    ).toEqual([
      [acme, "2026-11-30T00:00:00.000Z", 900],
      [globex, "2026-11-29T00:00:00.000Z", 10],
      [globex, "2026-11-30T00:00:00.000Z", 20],
    ]);
    // An environment whose reports named no hour is told nothing to settle.
    expect(batch.settlements.map((one) => one.hours)).toEqual([[], []]);
  });

  test("of no reports is empty", () => {
    const batch = LedgerBatch.of([]);
    expect([batch.hours, batch.notes, batch.settlements]).toEqual([[], [], []]);
  });
});
