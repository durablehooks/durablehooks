/**
 * What an operator is shown of the usage ledger: the fields the admin
 * contract lists, copied from what the ledger answers, and nothing more.
 */
import { describe, expect, test } from "bun:test";
import { OperatorEnvironmentUsage } from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import { UsageBucket } from "@durablehooks/usage/domain/UsageBucket";
import * as UsageWindow from "@durablehooks/usage/domain/UsageWindow";
import { DateTime, Schema } from "effect";
import * as UsageView from "../src/UsageView.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const now = DateTime.makeUnsafe("2026-11-30T12:34:00Z");
const range = UsageWindow.rangeOf("24h", now);
const at = (iso: string) => DateTime.makeUnsafe(iso);

const encode = Schema.encodeSync(Schema.toCodecJson(OperatorEnvironmentUsage));

describe("UsageView.environment", () => {
  test("copies the totals, the series, the reading and the reports", () => {
    const view = UsageView.environment({
      window: "24h",
      range,
      usage: new EnvironmentUsage({
        environmentId,
        workspaceId: "org_acme",
        meters: { requests: 3, request_bytes: 66 },
        storageBytes: 8192,
        storageReadAt: at("2026-11-30T12:30:00Z"),
        lastReportAt: at("2026-11-30T12:30:00Z"),
        finalReportAt: null,
      }),
      series: range.buckets.map(
        (start, n) =>
          new UsageBucket({
            start,
            meters: n === 23 ? { requests: 3, request_bytes: 66 } : {},
          }),
      ),
    });

    expect(encode(view)).toEqual({
      environmentId,
      workspaceId: "org_acme",
      window: "24h",
      grain: "hour",
      from: "2026-11-29T13:00:00.000Z",
      until: "2026-11-30T13:00:00.000Z",
      totals: { requests: 3, request_bytes: 66 },
      series: range.buckets.map((start, n) => ({
        start: DateTime.formatIso(start),
        meters: n === 23 ? { requests: 3, request_bytes: 66 } : {},
      })),
      storage: { bytes: 8192, readAt: "2026-11-30T12:30:00.000Z" },
      lastReportAt: "2026-11-30T12:30:00.000Z",
      finalReportAt: null,
    });
  });

  test("an environment with no workspace or reading, deleted, says so", () => {
    const view = UsageView.environment({
      window: "7d",
      range: UsageWindow.rangeOf("7d", now),
      usage: new EnvironmentUsage({
        environmentId,
        workspaceId: null,
        meters: {},
        storageBytes: null,
        storageReadAt: null,
        lastReportAt: at("2026-11-30T12:00:00Z"),
        finalReportAt: at("2026-11-30T12:00:00Z"),
      }),
      series: [],
    });

    expect(view.workspaceId).toBeNull();
    expect(view.grain).toBe("day");
    expect(view.storage).toBeNull();
    expect(view.totals).toEqual({});
    expect(view.finalReportAt).toEqual(at("2026-11-30T12:00:00Z"));
  });
});
