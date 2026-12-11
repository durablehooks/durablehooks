/**
 * What the API says of a workspace's plan (docs/billing.md): the refusal
 * of adding past one of its limits, and what the workspace has used in the
 * period (`GET /v1/workspaces/:workspaceId/usage`).
 *
 * The plans' numbers are the billing context's (`Plan.ts`), copied into
 * this contract's own shape here, so a dashboard and `dh` read a plan as
 * the API answers it and never the context's class.
 */
import { AllowanceState } from "@durablehooks/billing/domain/Allowance";
import { Limit } from "@durablehooks/billing/domain/Limits";
import { type Plan, PlanName } from "@durablehooks/billing/domain/Plan";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { Schema } from "effect";

/**
 * Adding this would take the workspace past one of its plan's limits:
 * `limit` says which, `allowed` the plan's number for it. Nothing was
 * added. A workspace already past a limit keeps what it has.
 */
export class PlanLimitReached extends Schema.TaggedError<PlanLimitReached>()(
  "PlanLimitReached",
  {
    limit: Limit,
    plan: PlanName,
    allowed: Schema.Int,
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** A plan, as a workspace on it is told. `null` in a limit is unlimited. */
export class PlanTerms extends Schema.Class<PlanTerms>(
  "@durablehooks/api/PlanTerms",
)({
  name: PlanName,
  /** Billable deliveries included in a period. */
  allowance: Count,
  /** How many days a settled request is kept. */
  historyDays: Count,
  /** Environments it may have, a member's local ones not counted. */
  environments: Schema.NullOr(Count),
  /** Members it may have, pending invitations counted. */
  members: Schema.NullOr(Count),
  /** The most retries routing may give a destination. */
  maxRetries: Count,
  price: Schema.Struct({
    /** A month, in US cents. */
    monthlyCents: Count,
    /** 100,000 billable deliveries past the allowance; `null`: not sold. */
    overageCentsPer100k: Schema.NullOr(Count),
  }),
}) {
  static of(plan: Plan): PlanTerms {
    return new PlanTerms({
      name: plan.name,
      allowance: plan.allowance,
      historyDays: plan.historyDays,
      environments: plan.environments,
      members: plan.members,
      maxRetries: plan.maxRetries,
      price: {
        monthlyCents: plan.monthlyCents,
        overageCentsPer100k: plan.overageCentsPer100k,
      },
    });
  }
}

/** One environment's share of what its workspace used. */
export class EnvironmentShare extends Schema.Class<EnvironmentShare>(
  "@durablehooks/api/EnvironmentShare",
)({
  id: EnvironmentId,
  name: DisplayName,
  slug: EnvironmentSlug,
  /** Billable deliveries in the period. */
  used: Count,
}) {}

/** Billing is off on this deployment: no plan is held to. */
export class BillingOff extends Schema.Class<BillingOff>(
  "@durablehooks/api/BillingOff",
)({
  billing: Schema.Literal(false),
}) {}

/**
 * A workspace's plan and what it used in the period so far, from the
 * ledger, a few minutes behind the environments.
 */
export class PlanUsage extends Schema.Class<PlanUsage>(
  "@durablehooks/api/PlanUsage",
)({
  billing: Schema.Literal(true),
  plan: PlanTerms,
  /** The calendar month in UTC: its first moment, and the next's. */
  period: Schema.Struct({
    start: Schema.DateTimeUtc,
    end: Schema.DateTimeUtc,
  }),
  /** Billable deliveries in the period, every environment's. */
  used: Count,
  /** Against the allowance: `near` from 80%, `reached` from 100%,
   * `refused` from where the plan refuses (110% on Free). */
  state: AllowanceState,
  /** While `refused`, the sender's webhooks are refused until then. */
  refusedUntil: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * The workspace's environments, oldest first, each with its share. One
   * the directory no longer has is not listed, and is still in `used`.
   */
  environments: Schema.Array(EnvironmentShare),
}) {}

/** What the usage endpoint answers. */
export const WorkspaceUsage = Schema.Union([BillingOff, PlanUsage]);
export type WorkspaceUsage = typeof WorkspaceUsage.Type;
