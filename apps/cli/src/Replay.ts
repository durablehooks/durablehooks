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
 * `dh requests replay --dry-run` sends nothing: it says what a replay
 * would do now, as the environment reads it (`ReplayPlan`): each
 * destination, how it is reached (an origin at most, never a path or
 * query), and whether its handler would run again or get it for the
 * first time; or why it would not be replayed at all.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type {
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
  | { readonly _tag: "One"; readonly id: DeliveryId }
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
}): Result.Result<DeliveriesReplay<Since>, ReplayUsage> => {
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
    return Result.succeed({ _tag: "One", id: input.id.value });
  }
  if (!input.failed) {
    return Result.fail(
      new ReplayUsage({
        message:
          "Which delivery? Give one (dh deliveries replay dlv_01...) or --failed for every failed one.",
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

/** What a bulk replay did, once every batch has been replayed. */
export const replayedCount = (count: number, withheld = 0): string =>
  (count === 0 && withheld === 0
    ? "No failed deliveries to replay."
    : `Replayed ${count} failed ${count === 1 ? "delivery" : "deliveries"}`) +
  (withheld === 0
    ? ""
    : `. Left ${withheld} failed: their source now enforces verification and they were never verified.`);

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
const plannedImpact = (target: ReplayTarget): string => {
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
        ? "pending: sent as due"
        : "retry scheduled: sent now";
  }
};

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
  const reach = (target: ReplayTarget) =>
    target.via === "listen" ? "via dh listen" : target.origin;
  const reachWidth = Math.max(
    ...plan.targets.map((target) => reach(target).length),
  );
  return [
    `Would replay to ${plan.targets.length === 1 ? "1 destination" : `${plan.targets.length} destinations`} now:`,
    ...plan.targets.map(
      (target) =>
        `  ${target.destination.padEnd(width)}  ${reach(target).padEnd(reachWidth)}  ${plannedImpact(target)}`,
    ),
    "Nothing was sent.",
  ].join("\n");
};
