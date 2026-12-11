/**
 * The ledger's questions, asked of a ledger with two workspaces and an
 * environment no workspace is known for, over ranges that leave some of
 * their usage out: totals and series for each scope, workspaces and
 * environments ranked, listed and by workspace, how many were active, the
 * largest storage readings, and which workspace each environment is
 * attributed to.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { ActiveCounts } from "@durablehooks/usage/domain/ActiveCounts";
import { EnvironmentStorage } from "@durablehooks/usage/domain/EnvironmentStorage";
import { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { DateTime, Effect, Layer, Option, Ref } from "effect";
import {
  at,
  environment,
  range,
  report,
  StatementLog,
  TestOwners,
  UsageTestLayer,
} from "./usageSupport.ts";

// Acme has two environments, Globex one, and one belongs to no workspace.
const acmeProduction = environment(1);
const acmeStaging = environment(2);
const globex = environment(3);
const local = environment(4);
/** Never reported. */
const unheardOf = environment(5);

/**
 * The ledger the reads are asked of:
 *
 * | environment    | 29th 23:00     | 30th 10:00   | 30th 11:00            | storage |
 * | -------------- | -------------- | ------------ | --------------------- | ------- |
 * | acmeProduction | requests 5     | requests 10  | requests 20, failed 1 | 7 000   |
 * | acmeStaging    |                | requests 1   |                       |         |
 * | globex         | requests 100   |              | requests 3, custom 9  | 9 000   |
 * | local          |                | requests 4   |                       | 500     |
 */
const Seeded = Layer.effectDiscard(
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const test = yield* TestOwners;
    yield* Ref.set(
      test.owners,
      new Map([
        [acmeProduction, "org_acme"],
        [acmeStaging, "org_acme"],
        [globex, "org_globex"],
      ]),
    );
    yield* ledger.record([
      report(
        acmeProduction,
        [
          ["2026-11-29T23:00:00Z", 1, { requests: 5 }],
          ["2026-11-30T10:00:00Z", 1, { requests: 10 }],
          ["2026-11-30T11:00:00Z", 2, { requests: 20, failed: 1 }],
        ],
        { sentAt: "2026-11-30T11:30:00Z", storageBytes: 7_000 },
      ),
      report(acmeStaging, [["2026-11-30T10:00:00Z", 1, { requests: 1 }]], {
        sentAt: "2026-11-30T10:30:00Z",
      }),
      report(
        globex,
        [
          ["2026-11-29T23:00:00Z", 1, { requests: 100 }],
          ["2026-11-30T11:00:00Z", 1, { requests: 3, custom: 9 }],
        ],
        { sentAt: "2026-11-30T11:10:00Z", storageBytes: 9_000 },
      ),
      report(local, [["2026-11-30T10:00:00Z", 1, { requests: 4 }]], {
        sentAt: "2026-11-30T10:20:00Z",
        storageBytes: 500,
      }),
    ]);
  }),
).pipe(Layer.provideMerge(UsageTestLayer));

/** The 30th, by the hour. */
const thirtieth = range("2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", "hour");
/** The 29th and the 30th, by the day. */
const twoDays = range("2026-11-29T00:00:00Z", "2026-12-01T00:00:00Z", "day");
/** 10:00 to 11:00 on the 30th: one hour. */
const tenOClock = range("2026-11-30T10:00:00Z", "2026-11-30T11:00:00Z", "hour");

describe("Owners", () => {
  it.effect(
    "each environment's workspace as the ledger attributed it, none for the rest",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        const owners = yield* reads.ownersOf([
          globex,
          acmeProduction,
          local,
          unheardOf,
          acmeStaging,
          globex,
        ]);
        expect(Object.fromEntries(owners)).toEqual({
          [acmeProduction]: "org_acme",
          [acmeStaging]: "org_acme",
          [globex]: "org_globex",
        });
        expect((yield* reads.ownersOf([])).size).toBe(0);
      }).pipe(Effect.provide(Seeded)),
  );
});

describe("Totals", () => {
  it.effect("for everyone, over a range by the hour and by the day", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(yield* reads.totals(UsageScope.all, thirtieth)).toEqual({
        requests: 38,
        failed: 1,
        custom: 9,
      });
      expect(yield* reads.totals(UsageScope.all, twoDays)).toEqual({
        requests: 143,
        failed: 1,
        custom: 9,
      });
      expect(yield* reads.totals(UsageScope.all, tenOClock)).toEqual({
        requests: 15,
      });
    }).pipe(Effect.provide(Seeded)),
  );

  it.effect("for a workspace, the unattributed, and an environment", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        yield* reads.totals(UsageScope.workspace("org_acme"), twoDays),
      ).toEqual({ requests: 36, failed: 1 });
      expect(
        yield* reads.totals(UsageScope.workspace("org_acme"), tenOClock),
      ).toEqual({ requests: 11 });
      expect(yield* reads.totals(UsageScope.unattributed, twoDays)).toEqual({
        requests: 4,
      });
      expect(
        yield* reads.totals(UsageScope.environment(globex), thirtieth),
      ).toEqual({ requests: 3, custom: 9 });
      expect(
        yield* reads.totals(UsageScope.workspace("org_nobody"), twoDays),
      ).toEqual({});
    }).pipe(Effect.provide(Seeded)),
  );
});

describe("Series", () => {
  it.effect("has every step of the range, empty ones with no meters", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      const series = yield* reads.series(
        UsageScope.workspace("org_acme"),
        range("2026-11-30T09:00:00Z", "2026-11-30T13:00:00Z", "hour"),
      );
      expect(
        series.map((bucket) => [
          DateTime.formatIso(bucket.start),
          bucket.meters,
        ]),
      ).toEqual([
        ["2026-11-30T09:00:00.000Z", {}],
        ["2026-11-30T10:00:00.000Z", { requests: 11 }],
        ["2026-11-30T11:00:00.000Z", { requests: 20, failed: 1 }],
        ["2026-11-30T12:00:00.000Z", {}],
      ]);
    }).pipe(Effect.provide(Seeded)),
  );

  it.effect("by the day, for everyone", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      const series = yield* reads.series(
        UsageScope.all,
        range("2026-11-28T00:00:00Z", "2026-12-01T00:00:00Z", "day"),
      );
      expect(
        series.map((bucket) => [
          DateTime.formatIso(bucket.start),
          bucket.meters,
        ]),
      ).toEqual([
        ["2026-11-28T00:00:00.000Z", {}],
        ["2026-11-29T00:00:00.000Z", { requests: 105 }],
        ["2026-11-30T00:00:00.000Z", { requests: 38, failed: 1, custom: 9 }],
      ]);
    }).pipe(Effect.provide(Seeded)),
  );
});

describe("Workspaces", () => {
  it.effect("ranked by a meter, the unattributed as one, largest first", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        yield* reads.workspaces(twoDays, {
          _tag: "Ranked",
          meter: "requests",
          limit: 10,
        }),
      ).toEqual([
        new WorkspaceUsage({
          workspaceId: "org_globex",
          meters: { requests: 103, custom: 9 },
          activeEnvironments: 1,
        }),
        new WorkspaceUsage({
          workspaceId: "org_acme",
          meters: { requests: 36, failed: 1 },
          activeEnvironments: 2,
        }),
        new WorkspaceUsage({
          workspaceId: null,
          meters: { requests: 4 },
          activeEnvironments: 1,
        }),
      ]);
    }).pipe(Effect.provide(Seeded)),
  );

  it.effect(
    "ranked within a range, limited, and only those with any of the meter",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        // Within the 30th, Acme is ahead of Globex.
        expect(
          (yield* reads.workspaces(thirtieth, {
            _tag: "Ranked",
            meter: "requests",
            limit: 2,
          })).map((entry) => entry.workspaceId),
        ).toEqual(["org_acme", null]);
        expect(
          yield* reads.workspaces(thirtieth, {
            _tag: "Ranked",
            meter: "failed",
            limit: 10,
          }),
        ).toEqual([
          new WorkspaceUsage({
            workspaceId: "org_acme",
            meters: { requests: 31, failed: 1 },
            activeEnvironments: 2,
          }),
        ]);
      }).pipe(Effect.provide(Seeded)),
  );

  it.effect("listed, in the order given, empty where nothing was counted", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        yield* reads.workspaces(tenOClock, {
          _tag: "Listed",
          workspaceIds: ["org_nobody", "org_globex", "org_acme"],
        }),
      ).toEqual([
        new WorkspaceUsage({
          workspaceId: "org_nobody",
          meters: {},
          activeEnvironments: 0,
        }),
        new WorkspaceUsage({
          workspaceId: "org_globex",
          meters: {},
          activeEnvironments: 0,
        }),
        new WorkspaceUsage({
          workspaceId: "org_acme",
          meters: { requests: 11 },
          activeEnvironments: 2,
        }),
      ]);
      expect(
        yield* reads.workspaces(tenOClock, {
          _tag: "Listed",
          workspaceIds: [],
        }),
      ).toEqual([]);
    }).pipe(Effect.provide(Seeded)),
  );
});

describe("Ranked", () => {
  it.effect(
    "the order is the order of the totals answered with it, workspaces and environments alike",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        const log = yield* StatementLog;
        for (const window of [twoDays, thirtieth, tenOClock]) {
          for (const meter of ["requests", "failed", "custom"]) {
            // Each in one statement: a report recorded between two could
            // not then set the order against the totals.
            const before = yield* Ref.get(log.statements);
            const workspaces = yield* reads.workspaces(window, {
              _tag: "Ranked",
              meter,
              limit: 10,
            });
            const environments = yield* reads.environments(window, {
              _tag: "Ranked",
              meter,
              limit: 10,
            });
            expect((yield* Ref.get(log.statements)) - before).toBe(2);
            for (const ranked of [workspaces, environments]) {
              const totals = ranked.map((entry) => entry.meters[meter] ?? 0);
              expect(totals.every((total) => total > 0)).toBe(true);
              expect(totals).toEqual([...totals].sort((a, b) => b - a));
            }
            // And the totals are the ones a read of the same workspaces
            // answers.
            const named = workspaces.flatMap((entry) =>
              entry.workspaceId === null ? [] : [entry.workspaceId],
            );
            expect(
              yield* reads.workspaces(window, {
                _tag: "Listed",
                workspaceIds: named,
              }),
            ).toEqual(workspaces.filter((entry) => entry.workspaceId !== null));
          }
        }
      }).pipe(Effect.provide(Seeded)),
  );
});

describe("Environments", () => {
  const production = (meters: Record<string, number>) =>
    new EnvironmentUsage({
      environmentId: acmeProduction,
      workspaceId: "org_acme",
      meters,
      storageBytes: 7_000,
      storageReadAt: at("2026-11-30T11:30:00Z"),
      lastReportAt: at("2026-11-30T11:30:00Z"),
      finalReportAt: null,
    });

  it.effect("of a workspace, each with its storage and last report", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        yield* reads.environments(tenOClock, {
          _tag: "InWorkspace",
          workspaceId: "org_acme",
        }),
      ).toEqual([
        production({ requests: 10 }),
        new EnvironmentUsage({
          environmentId: acmeStaging,
          workspaceId: "org_acme",
          meters: { requests: 1 },
          storageBytes: null,
          storageReadAt: null,
          lastReportAt: at("2026-11-30T10:30:00Z"),
          finalReportAt: null,
        }),
      ]);
      // One with nothing in the range is still there, with no meters.
      expect(
        (yield* reads.environments(
          range("2026-11-29T00:00:00Z", "2026-11-30T00:00:00Z", "day"),
          { _tag: "InWorkspace", workspaceId: "org_acme" },
        )).map((entry) => [entry.environmentId, entry.meters]),
      ).toEqual([
        [acmeProduction, { requests: 5 }],
        [acmeStaging, {}],
      ]);
      expect(
        (yield* reads.environments(twoDays, {
          _tag: "InWorkspace",
          workspaceId: null,
        })).map((entry) => [entry.environmentId, entry.meters]),
      ).toEqual([[local, { requests: 4 }]]);
    }).pipe(Effect.provide(Seeded)),
  );

  it.effect("listed, in the order given, one never heard of empty", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        yield* reads.environments(twoDays, {
          _tag: "Listed",
          environmentIds: [unheardOf, acmeProduction],
        }),
      ).toEqual([
        new EnvironmentUsage({
          environmentId: unheardOf,
          workspaceId: null,
          meters: {},
          storageBytes: null,
          storageReadAt: null,
          lastReportAt: null,
          finalReportAt: null,
        }),
        production({ requests: 35, failed: 1 }),
      ]);
    }).pipe(Effect.provide(Seeded)),
  );

  it.effect(
    "one by itself: none if never heard of, and still there with nothing in the range or after its final report",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        const ledger = yield* Ledger;
        const deleted = environment(6);
        yield* ledger.attribute(deleted, "org_acme");
        yield* ledger.record([
          report(deleted, [["2026-11-30T10:00:00Z", 2, { requests: 2 }]], {
            sentAt: "2026-11-30T10:45:00Z",
            final: true,
          }),
        ]);

        expect(yield* reads.environment(unheardOf, twoDays)).toEqual(
          Option.none(),
        );
        expect(yield* reads.environment(acmeProduction, twoDays)).toEqual(
          Option.some(production({ requests: 35, failed: 1 })),
        );
        expect(
          Option.map(
            yield* reads.environment(
              acmeStaging,
              range("2026-11-29T00:00:00Z", "2026-11-30T00:00:00Z", "day"),
            ),
            (entry) => entry.meters,
          ),
        ).toEqual(Option.some({}));
        expect(yield* reads.environment(deleted, twoDays)).toEqual(
          Option.some(
            new EnvironmentUsage({
              environmentId: deleted,
              workspaceId: "org_acme",
              meters: { requests: 2 },
              storageBytes: null,
              storageReadAt: null,
              lastReportAt: at("2026-11-30T10:45:00Z"),
              finalReportAt: at("2026-11-30T10:45:00Z"),
            }),
          ),
        );
      }).pipe(Effect.provide(Seeded)),
  );

  it.effect(
    "one whose first report is recorded while it is read is never shown without its workspace",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        const ledger = yield* Ledger;
        const test = yield* TestOwners;
        const newcomer = environment(7);
        yield* Ref.update(
          test.owners,
          (owners) => new Map([...owners, [newcomer, "org_acme"]]),
        );
        // The meter records its first report between the read's first
        // statement and its second, as it may on D1, which holds no
        // transaction.
        yield* StatementLog.between(
          1,
          ledger
            .record([
              report(newcomer, [["2026-11-30T10:00:00Z", 1, { requests: 1 }]]),
            ])
            .pipe(Effect.orDie, Effect.asVoid),
        );
        const during = yield* reads.environment(newcomer, thirtieth);
        // Not heard of yet, or heard of with its workspace: never as
        // nobody's, which the control plane would show.
        expect(
          Option.match(during, {
            onNone: () => "not yet",
            onSome: (entry) => entry.workspaceId,
          }),
        ).not.toBeNull();
        expect(
          Option.map(yield* reads.environment(newcomer, thirtieth), (entry) => [
            entry.workspaceId,
            entry.meters,
          ]),
        ).toEqual(Option.some(["org_acme", { requests: 1 }]));
      }).pipe(Effect.provide(Seeded)),
  );

  it.effect("ranked by a meter across every tenant, limited", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(
        (yield* reads.environments(twoDays, {
          _tag: "Ranked",
          meter: "requests",
          limit: 3,
        })).map((entry) => [entry.environmentId, entry.meters.requests]),
      ).toEqual([
        [globex, 103],
        [acmeProduction, 35],
        [local, 4],
      ]);
      expect(
        yield* reads.environments(thirtieth, {
          _tag: "Ranked",
          meter: "custom",
          limit: 10,
        }),
      ).toEqual([
        new EnvironmentUsage({
          environmentId: globex,
          workspaceId: "org_globex",
          meters: { requests: 3, custom: 9 },
          storageBytes: 9_000,
          storageReadAt: at("2026-11-30T11:10:00Z"),
          lastReportAt: at("2026-11-30T11:10:00Z"),
          finalReportAt: null,
        }),
      ]);
      expect(
        yield* reads.environments(thirtieth, {
          _tag: "Ranked",
          meter: "nothing_counted",
          limit: 10,
        }),
      ).toEqual([]);
    }).pipe(Effect.provide(Seeded)),
  );
});

describe("Active", () => {
  it.effect(
    "counts the environments and workspaces that counted anything",
    () =>
      Effect.gen(function* () {
        const reads = yield* UsageReads;
        expect(yield* reads.active(UsageScope.all, twoDays)).toEqual(
          new ActiveCounts({ environments: 4, workspaces: 2 }),
        );
        expect(
          yield* reads.active(
            UsageScope.all,
            range("2026-11-29T00:00:00Z", "2026-11-30T00:00:00Z", "day"),
          ),
        ).toEqual(new ActiveCounts({ environments: 2, workspaces: 2 }));
        expect(
          yield* reads.active(UsageScope.workspace("org_acme"), tenOClock),
        ).toEqual(new ActiveCounts({ environments: 2, workspaces: 1 }));
        expect(yield* reads.active(UsageScope.unattributed, twoDays)).toEqual(
          new ActiveCounts({ environments: 1, workspaces: 0 }),
        );
        expect(
          yield* reads.active(
            UsageScope.all,
            range("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "day"),
          ),
        ).toEqual(new ActiveCounts({ environments: 0, workspaces: 0 }));
      }).pipe(Effect.provide(Seeded)),
  );
});

describe("Storage", () => {
  it.effect("the largest newest readings first, limited", () =>
    Effect.gen(function* () {
      const reads = yield* UsageReads;
      expect(yield* reads.largestStorage(2)).toEqual([
        new EnvironmentStorage({
          environmentId: globex,
          workspaceId: "org_globex",
          bytes: 9_000,
          readAt: at("2026-11-30T11:10:00Z"),
        }),
        new EnvironmentStorage({
          environmentId: acmeProduction,
          workspaceId: "org_acme",
          bytes: 7_000,
          readAt: at("2026-11-30T11:30:00Z"),
        }),
      ]);
      expect((yield* reads.largestStorage(10)).length).toBe(3);
    }).pipe(Effect.provide(Seeded)),
  );
});
