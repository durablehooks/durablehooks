/**
 * The report's wire form and the hour a count belongs to. A report must
 * carry a meter the reader does not know yet, so a meter can be added to
 * an object without a change to the wire.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Schema } from "effect";
import * as Hour from "../src/domain/Hour.ts";
import { Meter, meters } from "../src/domain/Meter.ts";
import { HourTotals, UsageReport } from "../src/domain/UsageReport.ts";

const Json = Schema.toCodecJson(UsageReport);
const encode = Schema.encodeUnknownSync(Json);
const decode = Schema.decodeUnknownSync(Json);

const report = new UsageReport({
  environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  sentAt: DateTime.makeUnsafe("2026-11-30T12:04:00.000Z"),
  hours: [
    new HourTotals({
      hour: DateTime.makeUnsafe("2026-11-30T12:00:00.000Z"),
      version: 7,
      meters: { requests: 412, request_bytes: 9000, outbound_messages: 3 },
    }),
  ],
  storageBytes: 65_536,
  final: false,
});

describe("UsageReport", () => {
  test("goes as JSON and comes back the same, a meter added later included", () => {
    const json = encode(report);

    expect(json).toEqual({
      environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      sentAt: "2026-11-30T12:04:00.000Z",
      hours: [
        {
          hour: "2026-11-30T12:00:00.000Z",
          version: 7,
          meters: { requests: 412, request_bytes: 9000, outbound_messages: 3 },
        },
      ],
      storageBytes: 65_536,
      final: false,
    });
    expect(decode(json)).toEqual(report);
  });

  test("refuses a total that is not a whole count, and a version of none", () => {
    const json = encode(report) as {
      readonly hours: ReadonlyArray<Record<string, unknown>>;
    };

    expect(() =>
      decode({
        ...json,
        hours: [{ ...json.hours[0], meters: { requests: -1 } }],
      }),
    ).toThrow();
    expect(() =>
      decode({
        ...json,
        hours: [{ ...json.hours[0], meters: { requests: 1.5 } }],
      }),
    ).toThrow();
    expect(() =>
      decode({ ...json, hours: [{ ...json.hours[0], version: 0 }] }),
    ).toThrow();
  });

  test("the meters counted today are nine names", () => {
    expect(meters).toEqual([
      "requests",
      "request_bytes",
      "deliveries",
      "billable",
      "attempts",
      "relay_attempts",
      "delivered",
      "failed",
      "requests_rejected",
      "verified_receipts",
      "verified_dispatches",
      "verified_recoveries",
    ]);
    expect(Schema.is(Meter)("requests")).toBe(true);
    expect(Schema.is(Meter)("outbound_messages")).toBe(false);
  });
});

describe("Hour", () => {
  test("a moment belongs to the UTC hour it falls in", () => {
    const moment = DateTime.makeUnsafe("2026-11-30T12:59:59.999Z");

    expect(Hour.millisOf(moment)).toBe(Date.parse("2026-11-30T12:00:00.000Z"));
    expect(Hour.startOf(moment)).toEqual(
      DateTime.makeUnsafe("2026-11-30T12:00:00.000Z"),
    );
    expect(Hour.millisOf(DateTime.makeUnsafe("2026-11-30T13:00:00.000Z"))).toBe(
      Date.parse("2026-11-30T13:00:00.000Z"),
    );
  });
});
