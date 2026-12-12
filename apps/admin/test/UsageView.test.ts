/**
 * What an operator is shown of the usage ledger: the fields the admin
 * contract lists, copied from what the ledger and the directory answer,
 * and nothing more. A field added to a usage or directory type does not
 * appear, and a report that could not be recorded is shown without the
 * message it carried.
 */
import { describe, expect, test } from "bun:test";
import {
  OperatorEnvironmentUsage,
  OperatorUsageOverview,
  OperatorWorkspacesUsage,
  OperatorWorkspaceUsageDetail,
} from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PeopleCount } from "@durablehooks/tenancy/application/People";
import {
  DirectoryLookup,
  DirectorySizes,
} from "@durablehooks/tenancy/application/TenantDirectory";
import { EnvironmentEntry } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { ActiveCounts } from "@durablehooks/usage/domain/ActiveCounts";
import { DeadLetter, DeadLetters } from "@durablehooks/usage/domain/DeadLetter";
import { EnvironmentStorage } from "@durablehooks/usage/domain/EnvironmentStorage";
import { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import { UsageBucket } from "@durablehooks/usage/domain/UsageBucket";
import * as UsageWindow from "@durablehooks/usage/domain/UsageWindow";
import { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { DateTime, Schema } from "effect";
import * as UsageView from "../src/UsageView.ts";

const marker = "marker-5c1e";
const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const deletedId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");
const now = DateTime.makeUnsafe("2026-11-30T12:34:00Z");
const range = UsageWindow.rangeOf("24h", now);
const at = (iso: string) => DateTime.makeUnsafe(iso);

/** What a view would be sent as. */
const encode = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: S["Type"],
) => Schema.encodeSync(Schema.toCodecJson(schema))(value);

/** A value with a field its type does not list, as a later version might add. */
const withExtra = <A extends object>(value: A): A =>
  Object.assign(Object.create(Object.getPrototypeOf(value)), value, {
    secret: marker,
  });

const series = range.buckets.map(
  (start, n) =>
    new UsageBucket({
      start,
      meters:
        n === 23
          ? { requests: 3, request_bytes: 66 }
          : n === 0
            ? { requests: 2 }
            : {},
    }),
);

const encodedSeries = range.buckets.map((start, n) => ({
  start: DateTime.formatIso(start),
  meters:
    n === 23
      ? { requests: 3, request_bytes: 66 }
      : n === 0
        ? { requests: 2 }
        : {},
}));

/** The directory has Acme and its production environment, nothing else. */
const names = UsageView.namesOf(
  withExtra(
    new DirectoryLookup({
      workspaces: [
        withExtra(
          new WorkspaceSummary({
            id: WorkspaceId.make("org_acme"),
            name: "Acme",
            createdAt: at("2026-11-01T00:00:00Z"),
            memberCount: 2,
            environmentCount: 1,
          }),
        ),
      ],
      environments: [
        withExtra(
          new EnvironmentEntry({
            id: environmentId,
            workspaceId: WorkspaceId.make("org_acme"),
            slug: EnvironmentSlug.make("aaaaaaaaaaaa"),
            name: "production",
            createdAt: at("2026-11-01T00:00:00Z"),
            suspendedAt: null,
          }),
        ),
      ],
    }),
  ),
);

describe("UsageView.environment", () => {
  test("sums the displayed buckets and copies the previous window's totals, the series, the reading and the reports", () => {
    const view = UsageView.environment({
      window: "24h",
      range,
      usage: withExtra(
        new EnvironmentUsage({
          environmentId,
          workspaceId: "org_acme",
          meters: { requests: 3, request_bytes: 66 },
          storageBytes: 8192,
          storageReadAt: at("2026-11-30T12:30:00Z"),
          lastReportAt: at("2026-11-30T12:30:00Z"),
          finalReportAt: null,
        }),
      ),
      previousTotals: { requests: 1 },
      series,
    });

    expect(encode(OperatorEnvironmentUsage, view)).toEqual({
      environmentId,
      workspaceId: "org_acme",
      window: "24h",
      grain: "hour",
      from: "2026-11-29T13:00:00.000Z",
      until: "2026-11-30T13:00:00.000Z",
      totals: { requests: 5, request_bytes: 66 },
      previousTotals: { requests: 1 },
      series: encodedSeries,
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
      previousTotals: {},
      series: [],
    });

    expect(view.workspaceId).toBeNull();
    expect(view.grain).toBe("day");
    expect(view.storage).toBeNull();
    expect(view.totals).toEqual({});
    expect(view.previousTotals).toEqual({});
    expect(view.finalReportAt).toEqual(at("2026-11-30T12:00:00Z"));
  });
});

describe("UsageView.workspaces", () => {
  test("each row keeps its place, with its name where the directory has it, and the row with no workspace has neither", () => {
    const view = UsageView.workspaces({
      window: "24h",
      range,
      workspaces: [
        withExtra(
          new WorkspaceUsage({
            workspaceId: "org_acme",
            meters: { requests: 9 },
            activeEnvironments: 2,
          }),
        ),
        new WorkspaceUsage({
          workspaceId: null,
          meters: { requests: 4 },
          activeEnvironments: 1,
        }),
        new WorkspaceUsage({
          workspaceId: "org_gone",
          meters: {},
          activeEnvironments: 0,
        }),
      ],
      names,
    });

    const encoded = encode(OperatorWorkspacesUsage, view);
    expect(encoded).toEqual({
      window: "24h",
      grain: "hour",
      from: "2026-11-29T13:00:00.000Z",
      until: "2026-11-30T13:00:00.000Z",
      workspaces: [
        {
          workspaceId: "org_acme",
          name: "Acme",
          meters: { requests: 9 },
          activeEnvironments: 2,
        },
        {
          workspaceId: null,
          name: null,
          meters: { requests: 4 },
          activeEnvironments: 1,
        },
        {
          workspaceId: "org_gone",
          name: null,
          meters: {},
          activeEnvironments: 0,
        },
      ],
    });
    expect(JSON.stringify(encoded)).not.toContain(marker);
  });
});

describe("UsageView.overview", () => {
  const overview = UsageView.overview({
    window: "24h",
    range,
    totals: { requests: 13, failed: 2 },
    previousTotals: { requests: 5 },
    series,
    active: withExtra(new ActiveCounts({ environments: 3, workspaces: 1 })),
    directory: withExtra(
      new DirectorySizes({
        workspaces: 4,
        workspacesCreated: 1,
        environments: 7,
        suspendedEnvironments: 2,
      }),
    ),
    people: withExtra(new PeopleCount({ people: 6, created: 2 })),
    busiest: [
      new WorkspaceUsage({
        workspaceId: "org_acme",
        meters: { requests: 9, failed: 2 },
        activeEnvironments: 2,
      }),
    ],
    failing: [
      new WorkspaceUsage({
        workspaceId: "org_acme",
        meters: { requests: 9, failed: 2 },
        activeEnvironments: 2,
      }),
    ],
    storageLimitBytes: 10_000_000_000,
    largestStorage: [
      withExtra(
        new EnvironmentStorage({
          environmentId,
          workspaceId: "org_acme",
          bytes: 65_536,
          readAt: at("2026-11-30T12:30:00Z"),
        }),
      ),
      new EnvironmentStorage({
        environmentId: deletedId,
        workspaceId: "org_gone",
        bytes: 4096,
        readAt: at("2026-11-29T08:00:00Z"),
      }),
    ],
    deadLetters: new DeadLetters({
      total: 12,
      recent: [
        withExtra(
          new DeadLetter({
            id: "msg-1",
            at: at("2026-11-30T11:00:00Z"),
            environmentId,
            reason: "the ledger could not be written",
            message: `{"environmentId":"${environmentId}","note":"${marker}"}`,
          }),
        ),
        new DeadLetter({
          id: "msg-0",
          at: at("2026-11-30T10:00:00Z"),
          environmentId: null,
          reason: "the message did not decode",
          message: marker,
        }),
      ],
    }),
    names,
  });
  const encoded = encode(OperatorUsageOverview, overview) as {
    readonly storage: unknown;
    readonly deadLetters: unknown;
  };

  test("sums the displayed buckets and copies the previous window's totals, the series, the counts and the directory's sizes", () => {
    expect(encoded).toMatchObject({
      window: "24h",
      grain: "hour",
      from: "2026-11-29T13:00:00.000Z",
      until: "2026-11-30T13:00:00.000Z",
      totals: { requests: 5, request_bytes: 66 },
      previousTotals: { requests: 5 },
      series: encodedSeries,
      active: { environments: 3, workspaces: 1 },
      directory: {
        workspaces: 4,
        workspacesCreated: 1,
        people: 6,
        peopleCreated: 2,
        environments: 7,
        suspendedEnvironments: 2,
      },
      busiest: [
        {
          workspaceId: "org_acme",
          name: "Acme",
          meters: { requests: 9, failed: 2 },
          activeEnvironments: 2,
        },
      ],
      failing: [{ workspaceId: "org_acme", name: "Acme" }],
    });
  });

  test("names the largest environments where the directory still has them, against the limit", () => {
    expect(encoded.storage).toEqual({
      limitBytes: 10_000_000_000,
      largest: [
        {
          environmentId,
          workspaceId: "org_acme",
          name: "production",
          slug: "aaaaaaaaaaaa",
          workspaceName: "Acme",
          bytes: 65_536,
          readAt: "2026-11-30T12:30:00.000Z",
        },
        {
          environmentId: deletedId,
          workspaceId: "org_gone",
          name: null,
          slug: null,
          workspaceName: null,
          bytes: 4096,
          readAt: "2026-11-29T08:00:00.000Z",
        },
      ],
    });
  });

  test("says that reports failed and why, never what they carried", () => {
    expect(encoded.deadLetters).toEqual({
      total: 12,
      recent: [
        {
          id: "msg-1",
          at: "2026-11-30T11:00:00.000Z",
          environmentId,
          reason: "the ledger could not be written",
        },
        {
          id: "msg-0",
          at: "2026-11-30T10:00:00.000Z",
          environmentId: null,
          reason: "the message did not decode",
        },
      ],
    });
    expect(JSON.stringify(encoded)).not.toContain(marker);
    expect(JSON.stringify(encoded)).not.toContain(`"message"`);
  });
});

describe("UsageView.workspaceDetail", () => {
  test("holds each environment apart, deleted ones marked and unnamed", () => {
    const view = UsageView.workspaceDetail({
      workspaceId: WorkspaceId.make("org_acme"),
      window: "24h",
      range,
      totals: { requests: 5 },
      previousTotals: {},
      series,
      environments: [
        withExtra(
          new EnvironmentUsage({
            environmentId,
            workspaceId: "org_acme",
            meters: { requests: 3 },
            storageBytes: 8192,
            storageReadAt: at("2026-11-30T12:30:00Z"),
            lastReportAt: at("2026-11-30T12:30:00Z"),
            finalReportAt: null,
          }),
        ),
        new EnvironmentUsage({
          environmentId: deletedId,
          workspaceId: "org_acme",
          meters: { requests: 2 },
          storageBytes: null,
          storageReadAt: null,
          lastReportAt: at("2026-11-30T09:00:00Z"),
          finalReportAt: at("2026-11-30T09:00:00Z"),
        }),
      ],
      names,
    });

    const encoded = encode(OperatorWorkspaceUsageDetail, view);
    expect(encoded).toEqual({
      workspaceId: "org_acme",
      name: "Acme",
      window: "24h",
      grain: "hour",
      from: "2026-11-29T13:00:00.000Z",
      until: "2026-11-30T13:00:00.000Z",
      totals: { requests: 5, request_bytes: 66 },
      previousTotals: {},
      series: encodedSeries,
      environments: [
        {
          environmentId,
          name: "production",
          slug: "aaaaaaaaaaaa",
          meters: { requests: 3 },
          storage: { bytes: 8192, readAt: "2026-11-30T12:30:00.000Z" },
          lastReportAt: "2026-11-30T12:30:00.000Z",
          finalReportAt: null,
        },
        {
          environmentId: deletedId,
          name: null,
          slug: null,
          meters: { requests: 2 },
          storage: null,
          lastReportAt: "2026-11-30T09:00:00.000Z",
          finalReportAt: "2026-11-30T09:00:00.000Z",
        },
      ],
    });
    expect(JSON.stringify(encoded)).not.toContain(marker);
  });
});
