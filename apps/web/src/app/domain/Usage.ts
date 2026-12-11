/**
 * A workspace's plan and what it used, in the dashboard's words
 * (docs/billing.md, "What a workspace sees"): the plan's name, the period,
 * billable deliveries against the allowance, the state as a badge, and the
 * Overview's banner from `near` on. Settings' Usage section and the
 * Overview both say it from here, so the two never word it apart.
 *
 * Every date is UTC, as the period is. The period's `end` is the next
 * one's first moment, so the last day shown is the day before it; a
 * refusal lasts until that moment, which is said as its day.
 */
import type { PlanUsage } from "@durablehooks/api/Billing";
import { DateTime } from "effect";
import * as Format from "#lib/format";

export type State = PlanUsage["state"];

/** How a state is drawn: a badge's, a gauge's and a banner's tone. */
export type Tone = "default" | "warning" | "destructive";

/** A plan's name as a person reads it: `Free`. */
export const planTitle = (name: PlanUsage["plan"]["name"]): string =>
  `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/** The period, first day to last: `1 Dec – 31 Dec`. */
export const periodText = (period: PlanUsage["period"]): string =>
  `${Format.dayOfMonth(period.start)} – ${Format.dayOfMonth(
    DateTime.subtract(period.end, { milliseconds: 1 }),
  )}`;

/** Billable deliveries used of the allowance: `8,512 of 10,000`. */
export const usedText = (usage: PlanUsage): string =>
  `${Format.count(usage.used)} of ${Format.count(usage.plan.allowance)}`;

/** How much of the allowance is used, from 0; past 1 when over it. */
export const shareOf = (usage: PlanUsage): number =>
  usage.plan.allowance === 0
    ? usage.used > 0
      ? 1
      : 0
    : usage.used / usage.plan.allowance;

/** Refused only when the plan refuses: the rest are worth a look. */
export const toneOf = (state: State): Tone =>
  state === "ok" ? "default" : state === "refused" ? "destructive" : "warning";

/** The day webhooks are taken again, for a refused workspace. */
const until = (usage: PlanUsage): string =>
  Format.dayOfMonth(usage.refusedUntil ?? usage.period.end);

/** The badge beside the figure; none while it is `ok`. */
export const stateBadge = (usage: PlanUsage): string | undefined => {
  switch (usage.state) {
    case "ok":
      return undefined;
    case "near":
      return "Near limit";
    case "reached":
      return "Limit reached";
    case "refused":
      return `Refused until ${until(usage)}`;
  }
};

/** A limit of the plan: a number, or `Unlimited`. */
export const limitText = (limit: number | null): string =>
  limit === null ? "Unlimited" : Format.count(limit);

/** How long history is kept: `3 days`. */
export const daysText = (days: number): string =>
  `${Format.count(days)} ${days === 1 ? "day" : "days"}`;

/** Why a delivery is the unit, said beside the figure. */
export const unitTip =
  "A delivery is one webhook sent to one destination. Retries, replays of a delivery, held webhooks and test events are free; a replay to a destination connected since is a new delivery";

export interface Banner {
  readonly tone: "warning" | "destructive";
  readonly title: string;
  readonly text: string;
}

/**
 * What the Overview says from `near` on: the plan, and a line of facts.
 * Nothing while the workspace is `ok`.
 */
export const bannerOf = (usage: PlanUsage): Banner | undefined => {
  const plan = planTitle(usage.plan.name);
  const deliveries = `${usedText(usage)} deliveries`;
  switch (usage.state) {
    case "ok":
      return undefined;
    case "near":
      return {
        tone: "warning",
        title: `Near the ${plan} plan's limit`,
        text: `${deliveries} this month`,
      };
    case "reached":
      return {
        tone: "warning",
        title: `${plan} plan's limit reached`,
        text: `${deliveries} this month`,
      };
    case "refused":
      return {
        tone: "destructive",
        title: `Over the ${plan} plan's limit`,
        text: `Webhooks refused until ${until(usage)} · ${deliveries}`,
      };
  }
};
