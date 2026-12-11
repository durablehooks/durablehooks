/**
 * Where a workspace stands against its plan's allowance in a period
 * (docs/billing.md, "What a workspace sees"):
 *
 * - `ok` below 80% of it;
 * - `near` from 80%;
 * - `reached` from 100%: a paid plan stays here however far past it goes,
 *   since what is past it is sold;
 * - `refused` from the plan's `refusedAtPercent` (110% on Free): a
 *   sender's webhooks are refused until the period ends.
 *
 * Worked out in whole numbers, so no share is rounded across a boundary.
 */
import { Schema } from "effect";
import type { Plan } from "./Plan.ts";

export const AllowanceState = Schema.Literals([
  "ok",
  "near",
  "reached",
  "refused",
]);
export type AllowanceState = typeof AllowanceState.Type;

/** From this share of the allowance, in percent, a workspace is `near`. */
export const nearPercent = 80;

/** Whether `used` is at least `percent` of `allowance`. */
const atLeast = (used: number, allowance: number, percent: number) =>
  used * 100 >= allowance * percent;

/** Where `used` billable deliveries stand against a plan's allowance. */
export const stateOf = (plan: Plan, used: number): AllowanceState => {
  if (
    plan.refusedAtPercent !== null &&
    atLeast(used, plan.allowance, plan.refusedAtPercent)
  ) {
    return "refused";
  }
  if (atLeast(used, plan.allowance, 100)) {
    return "reached";
  }
  if (atLeast(used, plan.allowance, nearPercent)) {
    return "near";
  }
  return "ok";
};
