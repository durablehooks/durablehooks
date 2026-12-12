/**
 * What the meter tells each environment of a batch to hold itself to
 * (docs/billing.md, "Where it is decided"), worked out once the batch is
 * recorded, so what it counted is in the sums:
 *
 * 1. The workspace of each environment, as the ledger attributed it.
 * 2. What each of those workspaces counted in the period so far
 *    (`billable` and `requests_rejected`, from the ledger's days).
 * 3. Each workspace's plan, in one question.
 * 4. Each environment gets its workspace's terms (`Terms.of`, billing's
 *    rule), in the shape its object takes (`apps/environment`'s `Terms`).
 *
 * Terms carry the plan revision and period. Within both, an environment
 * keeps any refusal it has already received. The decision time orders
 * unversioned terms, including when billing is switched off.
 *
 * An environment the ledger holds no workspace for gets the terms of no
 * plan, and so does every environment with billing off, which asks
 * nothing. A read that fails fails this; `Batches.ts` then settles
 * without terms, so nothing an environment keeps of them changes.
 *
 * The meter is the one place billing's rule meets the object's shape, as
 * `EnvironmentCore.ts` is where routing's answer becomes delivery's input.
 */
import { BillingPeriod } from "@durablehooks/billing/domain/BillingPeriod";
import type { SubscriptionRepository } from "@durablehooks/billing/application/SubscriptionRepository";
import * as Sub from "@durablehooks/billing/domain/Subscription";
import type { Catalog } from "@durablehooks/billing/domain/Plan";
import type { Plan } from "@durablehooks/billing/domain/Plan";
import {
  Terms as BillingTerms,
  PeriodUsage,
} from "@durablehooks/billing/domain/Terms";
import { Terms as EnvironmentTerms } from "@durablehooks/environment/Terms";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import type { WorkspaceRef } from "@durablehooks/usage/domain/UsageScope";
import type { WorkspaceSelection } from "@durablehooks/usage/domain/WorkspaceSelection";
import type { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { DateTime, Effect } from "effect";

/** The terms an environment's object takes, from billing's. */
export const forEnvironment = (
  terms: BillingTerms,
  decidedAt: DateTime.Utc,
  scope?: { revision: number; periodStart: number },
): EnvironmentTerms =>
  new EnvironmentTerms({
    ...scope,
    historyDays: terms.historyDays,
    refuseUntil: terms.refuseUntil,
    refuseHeldUntil: terms.refuseHeldUntil,
    decidedAt,
  });

/** A period as the ledger is asked over it: its whole UTC days. */
export const rangeOf = (period: BillingPeriod): UsageRange =>
  new UsageRange({ from: period.start, until: period.end, grain: "day" });

/** What a workspace counted, as billing reads it. */
export const usageOf = (usage: WorkspaceUsage | undefined): PeriodUsage =>
  usage === undefined
    ? PeriodUsage.none
    : new PeriodUsage({
        billable: usage.meters["billable"] ?? 0,
        requestsRejected: usage.meters["requests_rejected"] ?? 0,
      });

export const make = <EO, RO, EW, RW, EP, RP>(options: {
  /** Billing on: `DURABLEHOOKS_BILLING`, with sign-in on. */
  readonly enabled: boolean;
  readonly accounts?: SubscriptionRepository["Service"]["list"];
  readonly catalog?: Catalog;
  /** The workspace the ledger holds for each environment (`UsageReads.ownersOf`). */
  readonly ownersOf: (
    environmentIds: ReadonlyArray<EnvironmentId>,
  ) => Effect.Effect<ReadonlyMap<EnvironmentId, WorkspaceRef>, EO, RO>;
  /** Workspaces' totals over a range (`UsageReads.workspaces`). */
  readonly workspaces: (
    range: UsageRange,
    selection: WorkspaceSelection,
  ) => Effect.Effect<ReadonlyArray<WorkspaceUsage>, EW, RW>;
  /** Each workspace's plan, every one answered (`Plans.ofMany`). */
  readonly plansOf: (
    workspaceIds: ReadonlyArray<WorkspaceRef>,
  ) => Effect.Effect<ReadonlyMap<WorkspaceRef, Plan>, EP, RP>;
}) =>
  Effect.fn("Meter.terms")(function* (
    environmentIds: ReadonlyArray<EnvironmentId>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "durablehooks.usage.environments": environmentIds.length,
      "durablehooks.billing.enabled": options.enabled,
    });
    const decidedAt = yield* DateTime.now;
    const none = forEnvironment(BillingTerms.none, decidedAt);
    const told = new Map<EnvironmentId, EnvironmentTerms>(
      environmentIds.map((environmentId) => [environmentId, none]),
    );
    if (!options.enabled || environmentIds.length === 0) {
      return told;
    }
    const owners = yield* options.ownersOf(environmentIds);
    const workspaceIds = [...new Set(owners.values())];
    if (workspaceIds.length === 0) {
      return told;
    }
    yield* Effect.annotateCurrentSpan(
      "durablehooks.billing.workspaces",
      workspaceIds.length,
    );
    const period = BillingPeriod.containing(decidedAt);
    const used = new Map(
      (yield* options.workspaces(rangeOf(period), {
        _tag: "Listed",
        workspaceIds,
      })).map((usage) => [usage.workspaceId, usage]),
    );
    const plans =
      options.accounts && options.catalog
        ? undefined
        : yield* options.plansOf(workspaceIds);
    const accounts = new Map(
      (options.accounts ? yield* options.accounts(workspaceIds) : []).map(
        (a) => [a.workspace, a],
      ),
    );
    const now = DateTime.toEpochMillis(decidedAt);
    const byWorkspace = new Map<WorkspaceRef, EnvironmentTerms>();
    for (const workspaceId of workspaceIds) {
      const account = accounts.get(workspaceId);
      const details = account?.details;
      const plan =
        details && options.catalog
          ? Sub.effective(details, options.catalog, now)
          : plans
            ? plans.get(workspaceId)
            : options.catalog?.free;
      if (plan === undefined) {
        // `Plans.ofMany` answers every workspace; one it did not is told
        // nothing new rather than guessed at.
        continue;
      }
      const actual = details?.subscription ? Sub.period(details, now) : period;
      let totals = used.get(workspaceId);
      if (details?.subscription) {
        const range = Sub.ledgerRange(actual);
        totals = range
          ? (yield* options.workspaces(new UsageRange(range), {
              _tag: "Listed",
              workspaceIds: [workspaceId],
            }))[0]
          : undefined;
      }
      byWorkspace.set(
        workspaceId,
        forEnvironment(
          BillingTerms.of(plan, actual, usageOf(totals)),
          decidedAt,
          options.accounts
            ? {
                revision: account?.revision ?? -1,
                periodStart: DateTime.toEpochMillis(actual.start),
              }
            : undefined,
        ),
      );
    }
    for (const environmentId of environmentIds) {
      const workspaceId = owners.get(environmentId);
      if (workspaceId === undefined) {
        continue;
      }
      const terms = byWorkspace.get(workspaceId);
      if (terms === undefined) {
        told.delete(environmentId);
      } else {
        told.set(environmentId, terms);
      }
    }
    return told;
  });
