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
import * as Allowance from "@durablehooks/billing/domain/Allowance";
import { BillingPeriod } from "@durablehooks/billing/domain/BillingPeriod";
import type { SubscriptionRepository } from "@durablehooks/billing/application/SubscriptionRepository";
import * as Subscription from "@durablehooks/billing/domain/Subscription";
import type { Catalog } from "@durablehooks/billing/domain/Plan";
import type { Plan } from "@durablehooks/billing/domain/Plan";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type {
  Access,
  Forbidden,
} from "@durablehooks/tenancy/application/Access";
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
          used: usedBy.get(environment.id) ?? 0,
        }),
    ),
  });
};

export const make = (options: {
  readonly enabled: boolean;
  readonly subscriptions: SubscriptionRepository["Service"];
  readonly catalog: Catalog;
  readonly payments: boolean;
  readonly access: Access["Service"];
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
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const account = yield* options.subscriptions.read(workspaceId);
    const details = Subscription.reconcile(
      account.details,
      account.details.subscription,
      now,
    );
    const period = Subscription.period(details, now);
    const plan =
      account.revision < 0
        ? options.catalog.free
        : Subscription.effective(details, options.catalog, now);
    const range = details.subscription
      ? Subscription.ledgerRange(period)
      : rangeOf(period);
    const ledger = range
      ? yield* options.reads.environments(new UsageRange(range), {
          _tag: "InWorkspace",
          workspaceId,
        })
      : [];
    const usage = answer({ plan, period, environments, ledger });
    if (principal._tag !== "SignedInUser" || !options.payments) return usage;
    const owner = (yield* options.subscriptions.owners(workspaceId)).some(
      (o) => o.userId === principal.userId,
    );
    if (!owner) {
      const allowed = yield* options.access
        .toManageInvitations(principal, workspaceId)
        .pipe(
          Effect.as(true),
          Effect.catchTag("Forbidden", () => Effect.succeed(false)),
        );
      if (!allowed) return usage;
    }
    const sub = details.subscription;
    return new PlanUsage({
      ...usage,
      payment: {
        options: (["pro", "scale"] as const).map((name) => ({
          name,
          monthlyCents: options.catalog[name].monthlyCents,
          allowance: options.catalog[name].allowance,
          rate: options.catalog[name].overageCentsPer100k ?? 0,
        })),
        status: sub
          ? sub.cancel
            ? "canceling"
            : sub.status
          : details.grant
            ? "grant"
            : details.checkoutUntil > now
              ? "pending"
              : "free",
        next: sub?.next ?? null,
        ...(owner &&
        details.payer === principal.userId &&
        details.checkoutUntil > now &&
        details.checkout &&
        !sub &&
        !details.grant
          ? { resume: details.checkout.plan }
          : {}),
        manage: owner && (!details.payer || details.payer === principal.userId),
        graceUntil: details.grace
          ? DateTime.makeUnsafe(details.grace.until)
          : null,
        grantUntil: details.grant
          ? DateTime.makeUnsafe(details.grant.until)
          : null,
      },
    });
  });
