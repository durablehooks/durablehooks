/**
 * What a workspace used in its period, as `GET /v1/workspaces/:id/usage`
 * answers it (docs/billing.md, "What a workspace sees"): its plan, the
 * period, the billable deliveries counted in the ledger over it, where
 * that stands against the allowance, and each environment's share.
 *
 * Read from the ledger (the Usage database, which this Worker binds as
 * the meter and the admin Workers do), a few minutes behind the
 * environments, and from the directory for the environments' names. An
 * environment the ledger has and the directory no longer does (deleted)
 * is not listed, and what it used is still in the total, as it is in what
 * the meter holds the workspace to.
 *
 * The caller is checked first (`Environments.ofWorkspaceUsage`, on
 * `Access.toWorkspaceUsage`: a member, or a key of one of its
 * environments). With billing off the answer is `{ billing: false }`, and
 * with sign-in off, where there are no workspaces, it is that before
 * anything is read.
 */
import {
  BillingOff,
  EnvironmentShare,
  PlanTerms,
  PlanUsage,
  type WorkspaceUsage,
} from "@durablehooks/api/Billing";
import type { Plans } from "@durablehooks/billing/application/Plans";
import * as Allowance from "@durablehooks/billing/domain/Allowance";
import { BillingPeriod } from "@durablehooks/billing/domain/BillingPeriod";
import type { Plan } from "@durablehooks/billing/domain/Plan";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { Forbidden } from "@durablehooks/tenancy/application/Access";
import type { Environments } from "@durablehooks/tenancy/application/Environments";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import type { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { UsageReads } from "@durablehooks/usage/application/UsageReads";
import type { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import { DateTime, Effect } from "effect";

const off = new BillingOff({ billing: false });

/** The meter billing counts. */
const billable = (usage: EnvironmentUsage): number =>
  usage.meters["billable"] ?? 0;

/** A period as the ledger is asked over it: its whole UTC days. */
export const rangeOf = (period: BillingPeriod): UsageRange =>
  new UsageRange({ from: period.start, until: period.end, grain: "day" });

/** The answer, from the plan, the period, the directory and the ledger. */
export const answer = (input: {
  readonly plan: Plan;
  readonly period: BillingPeriod;
  readonly environments: ReadonlyArray<Environment>;
  readonly ledger: ReadonlyArray<EnvironmentUsage>;
}): PlanUsage => {
  const usedBy = new Map(
    input.ledger.map((usage) => [usage.environmentId, billable(usage)]),
  );
  const used = input.ledger.reduce((sum, usage) => sum + billable(usage), 0);
  const state = Allowance.stateOf(input.plan, used);
  return new PlanUsage({
    billing: true,
    plan: PlanTerms.of(input.plan),
    period: { start: input.period.start, end: input.period.end },
    used,
    state,
    refusedUntil: state === "refused" ? input.period.end : null,
    environments: input.environments.map(
      (environment) =>
        new EnvironmentShare({
          id: environment.id,
          name: environment.name,
          slug: environment.slug,
          used: usedBy.get(environment.id) ?? 0,
        }),
    ),
  });
};

export const make = (options: {
  readonly enabled: boolean;
  readonly plans: Plans["Service"];
  readonly reads: UsageReads["Service"];
  readonly environments: Environments["Service"];
}) =>
  Effect.fn("WorkspaceUsage.read")(function* (
    principal: Principal,
    workspaceId: WorkspaceId,
  ): Effect.fn.Return<WorkspaceUsage, Forbidden | PersistenceError> {
    yield* Effect.annotateCurrentSpan(
      "durablehooks.billing.enabled",
      options.enabled,
    );
    if (principal._tag === "Anyone") {
      return off;
    }
    const environments = yield* options.environments.ofWorkspaceUsage(
      principal,
      workspaceId,
    );
    if (!options.enabled) {
      return off;
    }
    const period = BillingPeriod.containing(yield* DateTime.now);
    const [plan, ledger] = yield* Effect.all(
      [
        options.plans.of(workspaceId),
        options.reads.environments(rangeOf(period), {
          _tag: "InWorkspace",
          workspaceId,
        }),
      ],
      { concurrency: 2 },
    );
    return answer({ plan, period, environments, ledger });
  });
