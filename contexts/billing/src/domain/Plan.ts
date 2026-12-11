/**
 * The plans a workspace may be on, and what each allows (docs/billing.md,
 * "The plans"), as data. This is the one place any number of a plan is
 * written: the meter's terms, the API's limits, the dashboard's usage and
 * the pricing page all read it from here, so a plan changes in one place.
 *
 * `null` in a limit is unlimited. An allowance is in billable deliveries
 * a period (the `billable` meter, docs/billing.md, "The unit").
 *
 * A local stack may be given a smaller Free allowance, so a test can pass
 * it with a handful of webhooks (`BillingSettings.ts`): `Catalog.make`
 * takes it, and everything that reads a plan reads it from a catalog.
 */
import { Schema } from "effect";

/** A plan's name, as a workspace's row stores it. */
export const PlanName = Schema.Literals(["free", "pro", "scale"]);
export type PlanName = typeof PlanName.Type;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export class Plan extends Schema.Class<Plan>("@durablehooks/billing/Plan")({
  name: PlanName,
  /** What it costs a month, in US cents. */
  monthlyCents: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Billable deliveries included in a period. */
  allowance: Count,
  /**
   * What 100,000 billable deliveries past the allowance cost, in US cents;
   * `null` where nothing past it is sold (Free, which refuses instead).
   */
  overageCentsPer100k: Schema.NullOr(Count),
  /**
   * The share of the allowance, in percent, from which a sender's
   * webhooks are refused until the period ends; `null`: never.
   */
  refusedAtPercent: Schema.NullOr(Count),
  /**
   * How many days a request is kept once received. A held webhook is kept
   * the shorter of these and seven days, by the delivery context's rule
   * (`Retention.heldAtMost`), so a plan says nothing of its own of them.
   */
  historyDays: Count,
  /** Environments a workspace may have, a member's local ones not counted. */
  environments: Schema.NullOr(Count),
  /** Members a workspace may have. */
  members: Schema.NullOr(Count),
  /** The most retries routing may give a destination. */
  maxRetries: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}) {}

export const free = new Plan({
  name: "free",
  monthlyCents: 0,
  allowance: 10_000,
  overageCentsPer100k: null,
  refusedAtPercent: 110,
  historyDays: 3,
  environments: 2,
  members: 3,
  maxRetries: 9,
});

export const pro = new Plan({
  name: "pro",
  monthlyCents: 2_900,
  allowance: 250_000,
  overageCentsPer100k: 800,
  refusedAtPercent: null,
  historyDays: 30,
  environments: null,
  members: null,
  maxRetries: 20,
});

export const scale = new Plan({
  name: "scale",
  monthlyCents: 24_900,
  allowance: 3_000_000,
  overageCentsPer100k: 600,
  refusedAtPercent: null,
  historyDays: 90,
  environments: null,
  members: null,
  maxRetries: 20,
});

/** Every plan, cheapest first. */
export const all: ReadonlyArray<Plan> = [free, pro, scale];

/** How many Free workspaces one person may own. */
export const freeWorkspacesPerPerson = 2;

/**
 * Which plan each name is, on this deployment. The same as `all`, except
 * where a local stack was given a smaller Free allowance.
 */
export interface Catalog {
  readonly free: Plan;
  readonly pro: Plan;
  readonly scale: Plan;
}

export const Catalog = {
  /** The plans as sold. */
  standard: { free, pro, scale } as Catalog,

  /** The plans, with Free's allowance replaced where one is given. */
  make: (options: { readonly freeAllowance?: number | undefined } = {}) =>
    options.freeAllowance === undefined
      ? Catalog.standard
      : {
          free: new Plan({ ...free, allowance: options.freeAllowance }),
          pro,
          scale,
        },

  /** The plan a name is in a catalog. */
  plan: (catalog: Catalog, name: PlanName): Plan => catalog[name],
};
