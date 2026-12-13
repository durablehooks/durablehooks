/** The effective plan is distinct from what Polar last reported. A grant
 * never creates paid usage. Only history survives a lapse. */
import { DateTime, Schema } from "effect";
import { Catalog, Plan } from "./Plan.ts";
import { BillingPeriod } from "./BillingPeriod.ts";

import { Paid } from "./Paid.ts";
export { Paid };
export const Subscription = Schema.Struct({
  id: Schema.NonEmptyString,
  plan: Paid,
  start: Schema.Int,
  end: Schema.Int,
  status: Schema.Literals(["active", "past_due"]),
  cancel: Schema.Boolean,
  next: Schema.NullOr(Paid),
});
export type Subscription = typeof Subscription.Type;
export const Details = Schema.Struct({
  cycle: Schema.optionalKey(Schema.Int),
  subscription: Schema.NullOr(Subscription),
  grant: Schema.NullOr(Schema.Struct({ plan: Paid, until: Schema.Int })),
  grace: Schema.NullOr(Schema.Struct({ plan: Paid, until: Schema.Int })),
  checkoutUntil: Schema.Int,
  checkout: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ id: Schema.NonEmptyString, plan: Paid })),
  ),
  payer: Schema.NullOr(Schema.String),
  customer: Schema.NullOr(Schema.String),
});
export type Details = typeof Details.Type;
export const empty: Details = {
  subscription: null,
  grant: null,
  grace: null,
  checkoutUntil: 0,
  payer: null,
  customer: null,
};

/** Retire the entire team on lapse. Polar accepts events by customer,
 * so even an in-flight export must address the retired team. */
export const customerKey = (workspace: string, state: Details) =>
  state.cycle ? workspace + ":cycle-" + state.cycle : workspace;
export const workspaceOf = (key: string) => key.replace(/:cycle-[0-9]+$/, "");

export const reconcile = (
  old: Details,
  subscription: Subscription | null,
  now: number,
  endedAt?: number | null,
): Details => {
  if (subscription !== null)
    return {
      ...old,
      subscription,
      grant: null,
      grace: null,
      checkout: null,
      checkoutUntil: 0,
    };
  const grace =
    old.subscription === null
      ? old.grace
      : {
          plan: old.subscription.plan,
          until: Math.min(now, endedAt ?? old.subscription.end) + 14 * 86400000,
        };
  return {
    ...old,
    ...(old.subscription
      ? {
          cycle: (old.cycle ?? 0) + 1,
          customer: null,
          payer: null,
          checkoutUntil: 0,
        }
      : {}),
    subscription: null,
    grace: grace !== null && grace.until > now ? grace : null,
    grant: old.grant !== null && old.grant.until > now ? old.grant : null,
  };
};

export const effective = (
  state: Details,
  catalog: Catalog,
  now: number,
): Plan => {
  if (state.subscription) return catalog[state.subscription.plan];
  if (state.grant && state.grant.until > now) return catalog[state.grant.plan];
  if (state.grace && state.grace.until > now)
    return new Plan({
      ...catalog.free,
      historyDays: catalog[state.grace.plan].historyDays,
    });
  return catalog.free;
};
export const period = (state: Details, now: number) =>
  state.subscription === null
    ? BillingPeriod.containing(DateTime.makeUnsafe(now))
    : new BillingPeriod({
        start: DateTime.makeUnsafe(state.subscription.start),
        end: DateTime.makeUnsafe(state.subscription.end),
      });

/** Count an hour in the period containing its first instant. */
export const hourAtOrAfter = (ms: number) => Math.ceil(ms / 3600000) * 3600000;
/** A shortened subscription can end before its first billable hour. */
export const ledgerRange = (p: BillingPeriod) => {
  const from = hourAtOrAfter(DateTime.toEpochMillis(p.start));
  const until = hourAtOrAfter(DateTime.toEpochMillis(p.end));
  if (from >= until) return undefined;
  return {
    from: DateTime.makeUnsafe(from),
    until: DateTime.makeUnsafe(until),
    grain: "hour" as const,
  };
};
export const threshold = (used: number, allowance: number) =>
  used >= allowance ? 100 : used * 5 >= allowance * 4 ? 80 : null;
