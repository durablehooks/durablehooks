/**
 * `dh deliveries replay` and `dh requests replay`: what a call asked for,
 * and what is said about what was replayed. The commands themselves are in
 * `commands/Deliveries.ts` and `commands/Requests.ts`.
 *
 * `dh deliveries replay` is one command with two forms, so it reads as one
 * verb in help: a delivery named by its identifier, or every failed one
 * (`--failed`), narrowed by `--destination` and `--since`. Exactly one form
 * is given; anything else is refused before the API is called. The words
 * are "replay" throughout: a retry is what Durablehooks does on its own.
 *
 * A replay answers with the delivery reopened, before anything is sent: it
 * is pending, and its last status is still the attempt before the replay.
 * Printed as a delivery's line, that read `pending  500`, as if the replay
 * had failed. So a person is told it was accepted, which attempt comes
 * next, what the one before got, and the command that reads the result
 * where the replay was made. Nothing waits for it.
 *
 * `dh requests replay --dry-run` and `dh deliveries replay <id> --dry-run`
 * send nothing: they say what a replay would do now, as the environment
 * reads it (`ReplayPlan`, `DeliveryReplayPlan`): each destination, how it
 * is reached (an origin at most, never a path or query), whether its
 * handler would run again, get it for the first time, or be another
 * handler than its last attempt reached; or why it would not be replayed
 * at all. A dry run reserves nothing: the replay that follows it goes
 * where routing points when it runs, and says so, so the dry run never
 * reads as a confirmation the command then holds it to.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { movedReason } from "@durablehooks/delivery/application/DestinationMoved";
import type {
  DeliveryReplayPlan,
  ReplayPlan,
  ReplayTarget,
} from "@durablehooks/delivery/application/ReplayConditions";
import { Option, Result, Schema } from "effect";

/** A call of `dh deliveries replay` that names neither form, or both. */
export class ReplayUsage extends Schema.TaggedError<ReplayUsage>()(
  "ReplayUsage",
  { message: Schema.String },
) {}

/**
 * What `dh deliveries replay` is to do. `Since` is however `--since` was
 * read: this module only checks that it was given with `--failed`.
 */
export type DeliveriesReplay<Since> =
  | { readonly _tag: "One"; readonly id: DeliveryId; readonly dryRun: boolean }
  | {
      readonly _tag: "Failed";
      readonly destination: Option.Option<string>;
      readonly since: Option.Option<Since>;
    };

/** Which form of `dh deliveries replay` its arguments and flags name. */
export const choose = <Since>(input: {
  readonly id: Option.Option<DeliveryId>;
  readonly failed: boolean;
  readonly destination: Option.Option<string>;
  readonly since: Option.Option<Since>;
  readonly dryRun?: boolean;
}): Result.Result<DeliveriesReplay<Since>, ReplayUsage> => {
  const dryRun = input.dryRun === true;
  if (Option.isSome(input.id)) {
    if (
      input.failed ||
      Option.isSome(input.destination) ||
      Option.isSome(input.since)
    ) {
      return Result.fail(
        new ReplayUsage({
          message:
            "Give a delivery or --failed, not both. --destination and --since narrow --failed.",
        }),
      );
    }
    return Result.succeed({ _tag: "One", id: input.id.value, dryRun });
  }
  if (!input.failed) {
    return Result.fail(
      new ReplayUsage({
        message:
          "Which delivery? Give one (dh deliveries replay dlv_01...) or --failed for every failed one.",
      }),
    );
  }
  if (dryRun) {
    return Result.fail(
      new ReplayUsage({
        message:
          "--dry-run reads one delivery's replay: give a delivery (dh deliveries replay dlv_01... --dry-run).",
      }),
    );
  }
  return Result.succeed({
    _tag: "Failed",
    destination: input.destination,
    since: input.since,
  });
};

/** What the attempt before a replay came to, after "attempt 2". */
const previousWords = (delivery: Delivery): string | null => {
  switch (delivery.lastOutcome) {
    case "Responded":
      return delivery.responseStatus === null
        ? "got a response"
        : `got ${delivery.responseStatus}`;
    case "Unreachable":
      return "could not reach it";
    case "TimedOut":
      return "timed out";
    case null:
      return null;
  }
};

/**
 * One delivery a replay was accepted for: where it goes, that it is
 * pending and which attempt comes next, and what the attempt before the
 * replay got, said as the past. A delivery found in any other state (the
 * attempt under way settled it first) says that state instead.
 */
export const acceptedLine = (delivery: Delivery): string => {
  const where = `${delivery.id} to ${delivery.destination}`;
  if (delivery.status !== "pending") {
    return `${where}: ${delivery.status}${delivery.responseStatus === null ? "" : ` (${delivery.responseStatus})`}`;
  }
  const previous = previousWords(delivery);
  const before =
    previous === null || delivery.attemptCount === 0
      ? ""
      : `; before the replay, attempt ${delivery.attemptCount} ${previous}`;
  const sender = delivery.via === "listen" ? ", waiting for dh listen" : "";
  return `${where}: pending, attempt ${delivery.attemptCount + 1} next${sender}${before}`;
};

/**
 * What `dh deliveries replay <id>` says: accepted, the delivery's line,
 * and `check`, the command that reads its result.
 */
export const accepted = (delivery: Delivery, check: string): string =>
  [
    `Replay accepted. ${acceptedLine(delivery)}`,
    `Check the result: ${check}`,
  ].join("\n");

/**
 * What a bulk replay did, once every batch has been replayed: how many it
 * replayed, and how many it left failed and why (`withheld`, never
 * verified under a source that enforces now; `moved`, their destination
 * removed from routing or moved to the other sender).
 */
export const replayedCount = (
  count: number,
  withheld = 0,
  moved = 0,
): string => {
  const left = [
    withheld === 0
      ? undefined
      : `Left ${withheld} failed: their source now enforces verification and they were never verified.`,
    moved === 0
      ? undefined
      : `Left ${moved} failed: routing removed their destination or moved it to or from dh listen, so a replay would reach their old address.`,
  ].filter((line) => line !== undefined);
  if (left.length === 0) {
    return count === 0
      ? "No failed deliveries to replay."
      : `Replayed ${count} failed ${count === 1 ? "delivery" : "deliveries"}`;
  }
  return `Replayed ${count} failed ${count === 1 ? "delivery" : "deliveries"}. ${left.join(" ")}`;
};

/**
 * The deliveries a request was replayed to, one line each (`acceptedLine`),
 * then `check`, the command that reads their results; or why there were
 * none: routing sends its source nowhere, or not to the one named.
 */
export const requestReplayed = (
  replayed: ReadonlyArray<Delivery>,
  destination: Option.Option<string>,
  check: string,
): string => {
  if (replayed.length > 0) {
    return [
      "Replay accepted.",
      ...replayed.map(acceptedLine),
      `Check the results: ${check}`,
    ].join("\n");
  }
  return Option.match(destination, {
    onNone: () => "Nothing replayed: the request's source is not routed.",
    onSome: (name) =>
      `Nothing replayed: the request's source is not routed to ${name}.`,
  });
};

/** What a replay would do at one destination, in a few words. */
const plannedImpact = (target: Pick<ReplayTarget, "delivery">): string => {
  const delivery = target.delivery;
  if (delivery === null) return "first delivery";
  switch (delivery.status) {
    case "delivered":
      return "delivered before: its handler runs again";
    case "failed":
      return "failed: tried again";
    case "cancelled":
      return "cancelled: sent again";
    case "pending":
      return delivery.nextAttemptAt === null
        ? "pending: already due or in progress"
        : "retry moves up if still scheduled for later";
  }
};

/**
 * What follows every dry run: nothing was sent, and nothing was reserved.
 * The replay that follows is not held to what the dry run read.
 */
const notHeld =
  "Nothing was sent. This is not a confirmation: a replay goes where routing points when it runs.";

/** Where a destination's delivery is reached, an origin at most. */
const reachOf = (via: "dispatch" | "listen", origin: string) =>
  via === "listen" ? "via dh listen" : origin;

/**
 * What `dh requests replay --dry-run` says: the destinations a replay
 * would reach now and what it would do at each, or why it would not.
 * Nothing is sent, and routing may change before a replay is.
 */
export const requestPlanned = (
  plan: ReplayPlan,
  destination: Option.Option<string>,
): string => {
  switch (plan.refusal) {
    case "held":
      return "Would not replay: the request is held. Check it again with dh requests verify.";
    case "unverified":
      return "Would not replay: its source now enforces signature verification, and this request was never verified. Send a test event instead.";
    case "moved":
    case "removed": {
      const moved = plan.targets.find(
        (target) =>
          target.delivery !== null && target.delivery.via !== target.via,
      );
      return moved?.delivery == null
        ? "Would not replay: a delivery would go to an address routing no longer has."
        : `Would not replay: ${movedReason(moved.destination, "moved", moved.delivery.via)}`;
    }
    case null:
      break;
  }
  if (plan.targets.length === 0) {
    return Option.match(destination, {
      onNone: () => "Would replay nowhere: the request's source is not routed.",
      onSome: (name) =>
        `Would replay nowhere: the request's source is not routed to ${name}.`,
    });
  }
  const width = Math.max(
    ...plan.targets.map((target) => target.destination.length),
  );
  const reach = (target: ReplayTarget) => reachOf(target.via, target.origin);
  const reachWidth = Math.max(
    ...plan.targets.map((target) => reach(target).length),
  );
  return [
    `Would replay to ${plan.targets.length === 1 ? "1 destination" : `${plan.targets.length} destinations`} now:`,
    ...plan.targets.map(
      (target) =>
        `  ${target.destination.padEnd(width)}  ${reach(target).padEnd(reachWidth)}  ${plannedImpact(target)}${target.addressChanged ? " (a different address than its last attempt)" : ""}`,
    ),
    notHeld,
  ].join("\n");
};

/**
 * What `dh deliveries replay <id> --dry-run` says: where the replay would
 * go now and what it would do there, whether that is another address than
 * its last attempt reached, or why it would not be replayed.
 */
export const deliveryPlanned = (plan: DeliveryReplayPlan): string => {
  switch (plan.refusal) {
    case "unverified":
      return "Would not replay: its source now enforces signature verification, and its request was never verified. Send a test event instead.";
    case "moved":
    case "removed":
      return `Would not replay: ${movedReason(plan.destination, plan.refusal, plan.via)}`;
    case "held":
      return "Would not replay: its request is held. Check it again with dh requests verify.";
    case null:
      break;
  }
  const impact = plannedImpact({
    delivery: { ...plan.delivery, via: plan.via },
  });
  return [
    `Would replay ${plan.delivery.id} to ${plan.destination} ${reachOf(plan.via, plan.origin)}: ${impact}.`,
    ...(plan.addressChanged
      ? [
          `${plan.destination} points to a different address than its last attempt: the replay reaches that handler.`,
        ]
      : []),
    notHeld,
  ].join("\n");
};
