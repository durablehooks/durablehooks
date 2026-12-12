/**
 * The terms the meter tells a batch's environments: with billing off, the
 * terms of no plan, asking nothing; with it on, each environment its
 * workspace's, from the plan and what the workspace counted this calendar
 * month (the ledger asked once, over the month's days, and the plans once
 * for every workspace), and the terms of no plan for an environment no
 * workspace is known for. A read that fails fails the terms, which
 * `Batches` then settles without.
 */
import { describe, expect } from "bun:test";
import { empty } from "@durablehooks/billing/domain/Subscription";
import * as Plan from "@durablehooks/billing/domain/Plan";
import { Terms } from "@durablehooks/environment/Terms";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import type { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import type { WorkspaceSelection } from "@durablehooks/usage/domain/WorkspaceSelection";
import { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { DateTime, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import * as MeterTerms from "../src/Terms.ts";

const environment = (n: number) =>
  EnvironmentId.make(`env_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`);

// Free has two environments, one past 110% of its allowance; Pro is far
// past its own; Startup is on Free and well within it; one environment
// belongs to no workspace.
const freeA = environment(1);
const freeB = environment(2);
const pro = environment(3);
const startup = environment(4);
const unowned = environment(5);

const owners = new Map<EnvironmentId, string>([
  [freeA, "org_free"],
  [freeB, "org_free"],
  [pro, "org_pro"],
  [startup, "org_startup"],
]);

const usage: Record<string, Record<string, number>> = {
  org_free: { billable: 11_000, requests: 9_000 },
  org_pro: { billable: 900_000, requests_rejected: 2_500_001 },
  org_startup: { billable: 12, requests_rejected: 3 },
};

const plans = new Map<string, Plan.Plan>([
  ["org_free", Plan.free],
  ["org_pro", Plan.pro],
  ["org_startup", Plan.free],
]);

const now = DateTime.makeUnsafe("2026-12-31T23:59:00Z");
const monthEnd = DateTime.makeUnsafe("2027-01-01T00:00:00Z");

/** The decision on stand-in reads, and what each was asked. */
const decide = (options: {
  readonly enabled: boolean;
  readonly fail?: boolean;
}) => {
  const asked = {
    owners: [] as Array<ReadonlyArray<EnvironmentId>>,
    workspaces: [] as Array<{
      range: UsageRange;
      selection: WorkspaceSelection;
    }>,
    plans: [] as Array<ReadonlyArray<string>>,
  };
  const terms = MeterTerms.make({
    enabled: options.enabled,
    ownersOf: (environmentIds) =>
      Effect.sync(() => {
        asked.owners.push(environmentIds);
        return new Map(
          environmentIds.flatMap((id) => {
            const workspace = owners.get(id);
            return workspace === undefined ? [] : [[id, workspace] as const];
          }),
        );
      }),
    workspaces: (range, selection) =>
      Effect.sync(() => {
        asked.workspaces.push({ range, selection });
        return selection._tag === "Listed"
          ? selection.workspaceIds.map(
              (workspaceId) =>
                new WorkspaceUsage({
                  workspaceId,
                  meters: usage[workspaceId] ?? {},
                  activeEnvironments: 1,
                }),
            )
          : [];
      }),
    plansOf: (workspaceIds) =>
      Effect.suspend(() => {
        asked.plans.push(workspaceIds);
        return options.fail === true
          ? Effect.fail(
              new PersistenceError({
                operation: "WorkspacePlanRepository.plansOf",
                cause: "the control database is down",
              }),
            )
          : Effect.succeed(
              new Map(
                workspaceIds.map((id) => [id, plans.get(id) ?? Plan.free]),
              ),
            );
      }),
  });
  return { terms, asked };
};

describe("the meter's terms", () => {
  it.effect(
    "a paid cycle inside one hour retains paid terms with zero usage",
    () =>
      Effect.gen(function* () {
        const terms = MeterTerms.make({
          enabled: true,
          catalog: Plan.Catalog.standard,
          ownersOf: () => Effect.succeed(new Map([[pro, "org_pro"]])),
          workspaces: () => Effect.succeed([]),
          plansOf: () => Effect.succeed(plans),
          accounts: () =>
            Effect.succeed([
              {
                workspace: "org_pro",
                plan: "pro" as const,
                revision: 1,
                pending: 0,
                checked: 0,
                details: {
                  ...empty,
                  subscription: {
                    id: "sub",
                    plan: "pro" as const,
                    status: "active" as const,
                    start: Date.UTC(2026, 11, 12, 12, 24),
                    end: Date.UTC(2026, 11, 12, 12, 28),
                    cancel: false,
                    next: null,
                  },
                },
              },
            ]),
        });
        const told = yield* terms([pro]);
        expect(told.get(pro)?.historyDays).toBe(30);
        expect(told.get(pro)?.refuseUntil).toBeNull();
      }),
  );
  it.effect(
    "with billing off, every environment gets the terms of no plan, and nothing is asked",
    () =>
      Effect.gen(function* () {
        const { terms, asked } = decide({ enabled: false });

        const told = yield* terms([freeA, pro, unowned]);

        const none = Terms.none(yield* DateTime.now);
        expect([...told.entries()]).toEqual([
          [freeA, none],
          [pro, none],
          [unowned, none],
        ]);
        expect(asked).toEqual({ owners: [], workspaces: [], plans: [] });
      }),
  );

  it.effect(
    "with billing on, each environment gets its workspace's terms for the month",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(now));
        const { terms, asked } = decide({ enabled: true });

        const told = yield* terms([freeA, pro, freeB, startup, unowned]);

        const refusedFree = new Terms({
          historyDays: 3,
          refuseUntil: monthEnd,
          refuseHeldUntil: null,
          // Stamped with when the reads began, so a later batch wins.
          decidedAt: now,
        });
        expect(Object.fromEntries(told)).toEqual({
          // Free past 110%: refused until the month ends.
          [freeA]: refusedFree,
          [freeB]: refusedFree,
          // Pro is never refused, but holds too much: held ones are not kept.
          [pro]: new Terms({
            historyDays: 30,
            refuseUntil: null,
            refuseHeldUntil: monthEnd,
            decidedAt: now,
          }),
          [startup]: new Terms({
            historyDays: 3,
            refuseUntil: null,
            refuseHeldUntil: null,
            decidedAt: now,
          }),
          [unowned]: Terms.none(now),
        });

        // Each read once: the month's whole days, every workspace together.
        expect(asked.owners).toEqual([[freeA, pro, freeB, startup, unowned]]);
        expect(asked.workspaces).toHaveLength(1);
        const [{ range, selection }] = asked.workspaces as [
          (typeof asked.workspaces)[number],
        ];
        expect(range.grain).toBe("day");
        expect(DateTime.formatIso(range.from)).toBe("2026-12-01T00:00:00.000Z");
        expect(DateTime.formatIso(range.until)).toBe(
          "2027-01-01T00:00:00.000Z",
        );
        expect(selection).toEqual({
          _tag: "Listed",
          workspaceIds: ["org_free", "org_pro", "org_startup"],
        });
        expect(asked.plans).toEqual([["org_free", "org_pro", "org_startup"]]);
      }),
  );

  it.effect(
    "a workspace that counted nothing this month is within its allowance",
    () =>
      Effect.gen(function* () {
        const terms = MeterTerms.make({
          enabled: true,
          ownersOf: () => Effect.succeed(new Map([[freeA, "org_free"]])),
          workspaces: () => Effect.succeed([]),
          plansOf: () => Effect.succeed(new Map([["org_free", Plan.free]])),
        });

        const told = yield* terms([freeA]);

        expect(told.get(freeA)?.refuseUntil).toBeNull();
        expect(told.get(freeA)?.historyDays).toBe(3);
      }),
  );

  it.effect("environments no workspace is known for ask for no plan", () =>
    Effect.gen(function* () {
      const { terms, asked } = decide({ enabled: true });

      const told = yield* terms([unowned]);

      expect([...told.entries()]).toEqual([
        [unowned, Terms.none(yield* DateTime.now)],
      ]);
      expect(asked.workspaces).toEqual([]);
      expect(asked.plans).toEqual([]);
    }),
  );

  it.effect("a read that fails fails the terms", () =>
    Effect.gen(function* () {
      const { terms } = decide({ enabled: true, fail: true });

      const exit = yield* Effect.exit(terms([freeA]));

      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
