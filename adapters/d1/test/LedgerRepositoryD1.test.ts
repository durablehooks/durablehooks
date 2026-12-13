/**
 * What the ledger's repository asks of D1, rather than what it stores: no
 * statement binds more values than D1 allows, however large the batch,
 * and every read and write finds its rows through an index, never by
 * walking a table, so the questions across every tenant read the window
 * they ask about.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { DayKey, HourWrite } from "@durablehooks/usage/domain/LedgerBatch";
import { meters } from "@durablehooks/usage/domain/Meter";
import type { Grain, UsageRange } from "@durablehooks/usage/domain/UsageRange";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import { type SQL, sql } from "drizzle-orm";
import { DateTime, Effect, Exit, Ref } from "effect";
import * as LedgerRepositoryD1 from "../src/LedgerRepositoryD1.ts";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import {
  at,
  environment,
  maxBoundParameters,
  range,
  report,
  StatementLog,
  UsageTestLayer,
} from "./usageSupport.ts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";

/** The plan SQLite makes for a statement, one line per step. */
const planOf = (statement: SQL) =>
  Effect.gen(function* () {
    const db = yield* UsageDatabase;
    const rows = yield* db.all<{ detail: string }>(
      sql`EXPLAIN QUERY PLAN ${statement}`,
    );
    return rows.map((row) => row.detail);
  }).pipe(Effect.orDie);

/**
 * Whether a plan walks a table, or an index from end to end with no
 * bound: only a JSON list of the statement's own, the ranked rows a
 * ranked read has just chosen (`r`, at most its limit), and the dead
 * letters read newest first off their index and stopped at the limit,
 * may be read whole.
 */
const walksATable = (plan: ReadonlyArray<string>) =>
  plan.some(
    (line) =>
      line.startsWith("SCAN ") &&
      !line.startsWith("SCAN json_each") &&
      line !== "SCAN r" &&
      line !== "SCAN usage_dead_letters USING INDEX usage_dead_letters_at",
  );

/** The index a read is to use at a grain, if one is to be named. */
type Index = (grain: Grain) => string | null;

/** The index on the time column of the hours or the days. */
const byTime: Index = (grain) =>
  grain === "hour" ? "usage_hourly_hour" : "usage_daily_day";

/** The index on a meter and the time column. */
const byMeter: Index = (grain) =>
  grain === "hour" ? "usage_hourly_meter_hour" : "usage_daily_meter_day";

const hours = range("2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", "hour");
const days = range("2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z", "day");

describe("The database the tests run on", () => {
  it.effect("refuses a statement that binds more than D1's limit", () =>
    Effect.gen(function* () {
      const db = yield* UsageDatabase;
      const values = (n: number) =>
        sql.join(
          Array.from({ length: n }, (_, i) => sql`${i}`),
          sql`, `,
        );

      yield* db.all(sql`SELECT ${values(maxBoundParameters)}`);
      const refused = yield* Effect.exit(
        db.all(sql`SELECT ${values(maxBoundParameters + 1)}`),
      );

      expect(Exit.isFailure(refused)).toBe(true);
    }).pipe(Effect.provide(UsageTestLayer)),
  );
});

describe("Bound values", () => {
  it.effect(
    "a batch of a hundred reports of a week of hours each binds a handful per statement",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const reads = yield* UsageReads;
        const log = yield* StatementLog;
        const week = Array.from({ length: 168 }, (_, i) =>
          DateTime.formatIso(
            DateTime.makeUnsafe(Date.UTC(2026, 10, 23) + i * 3_600_000),
          ),
        );
        // Every meter an object counts, and one it does not yet.
        const totals = Object.fromEntries([
          ...meters.map((meter) => [meter, 2] as const),
          ["outbound_messages", 1] as const,
        ]);
        const batch = Array.from({ length: 100 }, (_, n) =>
          report(
            EnvironmentId.make(
              `env_01JDK3V8Q2Z5X7W9B4N6M0R${String(n).padStart(3, "0")}`,
            ),
            week.map((hour) => [hour, 1, totals] as const),
            { sentAt: "2026-11-30T00:00:00Z", storageBytes: 1_000 + n },
          ),
        );
        yield* Ref.set(log.mostBound, 0);

        yield* ledger.record(batch);
        yield* ledger.record(batch);

        expect(yield* Ref.get(log.mostBound)).toBeLessThanOrEqual(
          maxBoundParameters,
        );
        expect(
          yield* reads.totals(
            UsageScope.all,
            range("2026-11-23T00:00:00Z", "2026-11-30T00:00:00Z", "day"),
          ),
        ).toEqual({
          ...Object.fromEntries(meters.map((meter) => [meter, 2 * 168 * 100])),
          outbound_messages: 168 * 100,
        });
        expect(
          (yield* reads.environments(hours, {
            _tag: "Listed",
            environmentIds: batch.map((one) => one.environmentId),
          })).length,
        ).toBe(100);
      }).pipe(Effect.provide(UsageTestLayer)),
    { timeout: 60_000 },
  );
});

describe("Query plans", () => {
  const reads: ReadonlyArray<
    readonly [string, (range: UsageRange) => SQL, Index]
  > = [
    [
      "everyone's totals",
      (r) => LedgerRepositoryD1.totalsQuery(UsageScope.all, r),
      byTime,
    ],
    [
      "everyone's series",
      (r) => LedgerRepositoryD1.seriesQuery(UsageScope.all, r),
      byTime,
    ],
    [
      "everyone active",
      (r) => LedgerRepositoryD1.activeQuery(UsageScope.all, r),
      byTime,
    ],
    [
      "workspaces ranked by a meter",
      (r) => LedgerRepositoryD1.rankedWorkspacesQuery(r, "requests", 10),
      byMeter,
    ],
    [
      "environments ranked by a meter",
      (r) => LedgerRepositoryD1.rankedEnvironmentsQuery(r, "requests", 10),
      byMeter,
    ],
    [
      "a workspace's totals",
      (r) => LedgerRepositoryD1.totalsQuery(UsageScope.workspace("org_a"), r),
      () => "usage_environments_workspace_id",
    ],
    [
      "the unattributed's totals",
      (r) => LedgerRepositoryD1.totalsQuery(UsageScope.unattributed, r),
      () => "usage_environments_workspace_id",
    ],
    [
      "an environment's series",
      (r) =>
        LedgerRepositoryD1.seriesQuery(
          UsageScope.environment(environment(1)),
          r,
        ),
      () => null,
    ],
    [
      "a page of workspaces",
      (r) => LedgerRepositoryD1.workspaceMetersQuery(r, ["org_a", "org_b"]),
      () => "usage_environments_workspace_id",
    ],
    [
      "a page of workspaces, active",
      (r) => LedgerRepositoryD1.workspaceActiveQuery(r, ["org_a", "org_b"]),
      () => "usage_environments_workspace_id",
    ],
    [
      "a workspace's environments",
      (r) =>
        LedgerRepositoryD1.environmentMetersQuery(r, {
          _tag: "InWorkspace",
          workspaceId: "org_a",
        }),
      () => "usage_environments_workspace_id",
    ],
    [
      "listed environments",
      (r) =>
        LedgerRepositoryD1.environmentMetersQuery(r, {
          _tag: "Listed",
          environmentIds: [environment(1), environment(2)],
        }),
      () => null,
    ],
  ];

  for (const [name, query, index] of reads) {
    for (const r of [hours, days]) {
      it.effect(`${name}, by the ${r.grain}`, () =>
        Effect.gen(function* () {
          const plan = yield* planOf(query(r));
          expect(walksATable(plan)).toBe(false);
          const named = index(r.grain);
          if (named !== null) {
            expect(plan.join("\n")).toContain(`USING INDEX ${named} (`);
          }
        }).pipe(Effect.provide(UsageTestLayer)),
      );
    }
  }

  it.effect("the largest readings and the newest dead letters", () =>
    Effect.gen(function* () {
      const storage = yield* planOf(LedgerRepositoryD1.largestStorageQuery(10));
      const letters = yield* planOf(
        LedgerRepositoryD1.recentDeadLettersQuery(10),
      );
      expect(walksATable(storage)).toBe(false);
      expect(storage.join("\n")).toContain(
        "USING INDEX usage_environments_storage_bytes",
      );
      expect(storage.join("\n")).not.toContain("TEMP B-TREE");
      expect(letters).toEqual([
        "SCAN usage_dead_letters USING INDEX usage_dead_letters_at",
      ]);
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect("the writes find each hour and day by its key", () =>
    Effect.gen(function* () {
      const hour = new HourWrite({
        environmentId: environment(1),
        hour: at("2026-11-30T12:00:00Z"),
        version: 2,
        meters: { requests: 1 },
        verifiedVersions: {},
      });
      const now = at("2026-11-30T12:05:00Z");
      for (const statement of [
        LedgerRepositoryD1.writeHoursStatement([hour], now),
        LedgerRepositoryD1.zeroHoursStatement([hour], now),
        LedgerRepositoryD1.rollUpStatement([
          new DayKey({
            environmentId: environment(1),
            day: at("2026-11-30T00:00:00Z"),
          }),
        ]),
      ]) {
        const plan = yield* planOf(statement);
        expect(walksATable(plan)).toBe(false);
        expect(plan.join("\n")).toContain(
          "USING INDEX sqlite_autoindex_usage_hourly_1 (environment_id=? AND hour",
        );
      }
    }).pipe(Effect.provide(UsageTestLayer)),
  );
});
