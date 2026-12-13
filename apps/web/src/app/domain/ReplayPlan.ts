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
 *
 * The same words serve one delivery's replay (`DeliveryReplayPlan`). A
 * destination that kept its name and was given another URL since its
 * last attempt is said to (`changedWords`): the replay reaches another
 * handler, which a person confirms on purpose. A delivery that would not
 * follow routing (its destination removed, or moved to or from `dh
 * listen`) is never offered: the environment refuses it, and the words
 * say what to change (`movedReason`).
 */
import { movedReason } from "@durablehooks/delivery/application/DestinationMoved";
import type {
  DeliveryExpectation,
  DeliveryReplayPlan,
  ReplayPlan,
  ReplayTarget,
} from "@durablehooks/delivery/application/ReplayConditions";
import type { DeliveryVia } from "@durablehooks/delivery/domain/Delivery";
import type { DateTime } from "effect";
import * as Format from "#lib/format";

/** How a recipient is reached: by a machine, or at its origin. */
export const reachOf = (target: {
  readonly via: DeliveryVia;
  readonly origin: string;
}): string => (target.via === "listen" ? "via dh listen" : target.origin);

/**
 * Said of a recipient whose address changed since its delivery's last
 * attempt: same name, another URL, so another handler gets the replay.
 */
export const changedWords =
  "Address changed since its last attempt: the replay goes to the new one";

/** What a replay acts on at one destination: the delivery there, if any. */
interface Acted {
  readonly delivery: {
    readonly status: DeliveryExpectation["status"];
    readonly nextAttemptAt: DateTime.Utc | null;
  } | null;
}

/** What the replay does at one destination, in a few words. */
export type Impact =
  | "first"
  | "again-delivered"
  | "again-failed"
  | "again-cancelled"
  | "brought-forward"
  | "pending";

export const impactOf = (target: Acted): Impact => {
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
export const impactWords = (target: Acted): string => {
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
        ? "Retry due now"
        : `Retry at ${Format.clock(at)} moves up if still scheduled for later`;
    }
    case "pending":
      return "Pending: already due or in progress";
  }
};

/** Whether the impact runs a handler that already succeeded. */
export const duplicates = (target: Acted): boolean =>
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
  const moved = plan.targets.filter((target) => target.addressChanged).length;
  const parts = [
    moved === 0
      ? undefined
      : `${moved} ${moved === 1 ? "destination points" : "destinations point"} to a new address`,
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
    case "moved":
    case "removed": {
      const moved = plan.targets.find(
        (target) =>
          target.delivery !== null && target.delivery.via !== target.via,
      );
      return moved?.delivery == null
        ? "Not replayed: a delivery would go to an address routing no longer has."
        : `Not replayed: ${movedReason(moved.destination, "moved", moved.delivery.via)}`;
    }
    case null:
      return undefined;
  }
};

/**
 * Whether one delivery's plan still shows it as the person saw it: its
 * status and attempts as the environment counts them. When not, nothing
 * is asked: it changed since they looked.
 */
export const sameAsShown = (
  plan: DeliveryReplayPlan,
  shown: DeliveryExpectation,
): boolean =>
  plan.delivery.status === shown.status &&
  plan.delivery.attemptCount === shown.attemptCount;

/** Why one delivery is not replayed, said in place of its question. */
export const deliveryRefusalWords = (
  plan: DeliveryReplayPlan,
): string | undefined => {
  switch (plan.refusal) {
    case "held":
      return "Held requests are not replayed. Fix the source's secret, then check it again.";
    case "unverified":
      return "Its source now enforces signature verification, and this request was never verified, so it is not replayed. Send a test event instead.";
    case "moved":
    case "removed":
      return `Not replayed: ${movedReason(plan.destination, plan.refusal, plan.via)}`;
    case null:
      return undefined;
  }
};

/** Said when a delivery changed between the press and the plan read. */
export const changedSinceWords =
  "Nothing was sent: the delivery changed since you looked. Review it, then replay again.";
