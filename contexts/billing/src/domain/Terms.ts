/**
 * What an environment is held to (docs/billing.md, "Where it is
 * decided"): how many days it keeps its history (a held webhook the
 * shorter of those and seven), and until when it refuses a sender's
 * webhooks, or the ones it would hold.
 * The meter Worker works them out for each workspace from its plan and
 * what it used in the period so far, and tells each of its environments
 * with the settle it sends anyway.
 *
 * - **Refused** while the plan's allowance state is `refused` (Free past
 *   110%), until the period ends: the period ending lifts it by itself,
 *   since an environment that is refused may not report again to be told.
 * - **Held webhooks not kept** once more were held in the period than ten
 *   times the allowance, on any plan: verification failing at that rate
 *   is a sender misconfigured or an attack, and each would be a row.
 *
 * The terms of no plan (billing off, or an environment no workspace is
 * known for) refuse nothing and say no days, so the environment keeps
 * history as its deployment does (`DURABLEHOOKS_RETENTION_DAYS`, for good
 * when unset): how an environment runs when it is told nothing.
 */
import { Schema } from "effect";
import * as Allowance from "./Allowance.ts";
import type { BillingPeriod } from "./BillingPeriod.ts";
import type { Plan } from "./Plan.ts";

/** Past this many times the allowance held, held webhooks are not kept. */
export const heldPastAllowanceTimes = 10;

const Days = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What a workspace counted in a period so far. */
export class PeriodUsage extends Schema.Class<PeriodUsage>(
  "@durablehooks/billing/PeriodUsage",
)({
  /** Billable deliveries (the `billable` meter). */
  billable: Count,
  /** Webhooks held by verification (the `requests_rejected` meter). */
  requestsRejected: Count,
}) {
  static readonly none = new PeriodUsage({ billable: 0, requestsRejected: 0 });
}

export class Terms extends Schema.Class<Terms>("@durablehooks/billing/Terms")({
  /** A request is kept this many days; `null`, as the deployment says. */
  historyDays: Schema.NullOr(Days),
  /** Every sender's webhook is refused until then. */
  refuseUntil: Schema.NullOr(Schema.DateTimeUtc),
  /** A webhook that would be held is refused, and not kept, until then. */
  refuseHeldUntil: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** The terms of no plan: refuse nothing, keep as the deployment does. */
  static readonly none = new Terms({
    historyDays: null,
    refuseUntil: null,
    refuseHeldUntil: null,
  });

  /** A workspace's terms on a plan, from what it used so far in a period. */
  static of(plan: Plan, period: BillingPeriod, usage: PeriodUsage): Terms {
    const refused = Allowance.stateOf(plan, usage.billable) === "refused";
    const heldPast =
      usage.requestsRejected > heldPastAllowanceTimes * plan.allowance;
    return new Terms({
      historyDays: plan.historyDays,
      refuseUntil: refused ? period.end : null,
      refuseHeldUntil: heldPast ? period.end : null,
    });
  }
}
