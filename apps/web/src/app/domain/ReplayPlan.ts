/**
 * The words of the question asked before a request is replayed, from what
 * the environment says the replay would do (`ReplayPlan`): each recipient
 * by name, how it is reached, and what the replay does there, so a person
 * confirms exactly the destinations, duplicates and first deliveries it
 * will make. Never a URL: an origin (scheme, host and port) at most, which
 * the environment gives without path, query or credentials.
 *
 * What it confirms is sent back (`expectationOf`), and the environment
 * refuses it if routing or a delivery has changed since, so these words
 * are never more than a moment old when they are acted on.
 */
import type {
  ReplayPlan,
  ReplayTarget,
} from "@durablehooks/delivery/application/ReplayConditions";
import * as Format from "#lib/format";

/** How a recipient is reached: by a machine, or at its origin. */
export const reachOf = (target: ReplayTarget): string =>
  target.via === "listen" ? "via dh listen" : target.origin;

/** What the replay does at one destination, in a few words. */
export type Impact =
  | "first"
  | "again-delivered"
  | "again-failed"
  | "again-cancelled"
  | "brought-forward"
  | "pending";

export const impactOf = (target: ReplayTarget): Impact => {
  const delivery = target.delivery;
  if (delivery === null) return "first";
  switch (delivery.status) {
    case "delivered":
      return "again-delivered";
    case "failed":
      return "again-failed";
    case "cancelled":
      return "again-cancelled";
    case "pending":
      return delivery.nextAttemptAt === null ? "pending" : "brought-forward";
  }
};

/** The impact as said beside the destination. */
export const impactWords = (target: ReplayTarget): string => {
  const impact = impactOf(target);
  switch (impact) {
    case "first":
      return "New: first delivery";
    case "again-delivered":
      return "Delivered: handler runs again";
    case "again-failed":
      return "Failed: tried again";
    case "again-cancelled":
      return "Cancelled: sent again";
    case "brought-forward": {
      const at = target.delivery?.nextAttemptAt;
      return at === null || at === undefined
        ? "Retry sent now"
        : `Retry at ${Format.clock(at)} sent now`;
    }
    case "pending":
      return "Pending: sent as due";
  }
};

/** Whether the impact runs a handler that already succeeded. */
export const duplicates = (target: ReplayTarget): boolean =>
  impactOf(target) === "again-delivered";

/**
 * Whether the replay can be confirmed: it is not refused, and it goes
 * somewhere. A replay to nowhere is never offered as one.
 */
export const confirmable = (plan: ReplayPlan): boolean =>
  plan.refusal === null && plan.targets.length > 0;

/** The confirming button's words: whom it replays to. */
export const confirmLabel = (plan: ReplayPlan): string => {
  const [only] = plan.targets;
  return plan.targets.length === 1 && only !== undefined
    ? `Replay to ${only.destination}`
    : `Replay to ${plan.targets.length} destinations`;
};

/** A line under the list: how many handlers run again, if any. */
export const summary = (plan: ReplayPlan): string => {
  const again = plan.targets.filter(duplicates).length;
  const first = plan.targets.filter(
    (target) => impactOf(target) === "first",
  ).length;
  const parts = [
    again === 0
      ? undefined
      : `${again} ${again === 1 ? "handler that succeeded runs" : "handlers that succeeded run"} again`,
    first === 0
      ? undefined
      : `${first} ${first === 1 ? "destination gets" : "destinations get"} it for the first time`,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? "" : `${parts.join(", ")}.`;
};

/** Why a request is not replayed, said in place of the question. */
export const refusalWords = (
  plan: ReplayPlan,
  source: string | null,
): string | undefined => {
  switch (plan.refusal) {
    case "held":
      return "Held requests are not replayed. Fix the source's secret, then check it again.";
    case "unverified":
      return `${source ?? "Its source"} now enforces signature verification, and this request was never verified, so it is not replayed. Send a test event instead.`;
    case null:
      return undefined;
  }
};
