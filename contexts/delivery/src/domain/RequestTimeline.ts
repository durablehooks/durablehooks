/**
 * A request's timeline (docs/timeline.md): everything that happened to one
 * webhook, from the moment it arrived to the last attempt of each delivery,
 * in the product's own words. Its stages (Received, Verify, Route,
 * Deliver), each in a state and, when it did nothing, saying why; and a
 * lane per delivery, whose steps are its attempts, the waits between them,
 * the marks of what was done by hand, and how it ended.
 *
 * It is folded here, from what is already kept: the request, its
 * deliveries, their attempts and the change log's events about them
 * (`fold`). No row is written for it. Every rule of what is said and what
 * is left out is in this module, so a client draws what it is told and
 * an agent reading the API is not left to infer it:
 *
 * - A delivery queued again, offered to a machine, or claimed is never a
 *   step: those are how we work, not what happened to the webhook.
 * - Received, Verify and Route are one call, and only the arrival is
 *   kept, so on arrival the three share that moment: a check is never
 *   said to have taken time nobody measured. A check made again, a
 *   replay and each attempt have times of their own.
 * - Events are read in the order they were written, not by their times:
 *   an attempt's start is its sender's clock (a machine's, for `dh
 *   listen`), and the log's order is the order things happened.
 * - The sweep giving up a delivery no machine took is recorded as an
 *   attempt (`sentNothing`), and said as what it was: a wait for a
 *   machine, and the end of the lane. It is no attempt.
 *
 * What is not kept is not made up. When a pause began is kept only while
 * it lasts (`pausedSince`): a pause that has ended shows only where it
 * ended, on a machine's delivery (`DeliveryResumed`), drawn from the
 * lane's last point before it; on a delivery the dispatcher sends, an
 * ended pause leaves no trace, and its next attempt simply comes later.
 *
 * The verdict comes in as this context keeps it (`Verification.ts`), so
 * nothing here knows how a signature is checked.
 */
import { DateTime, Duration, Schema } from "effect";
import {
  type Attempt,
  DurationMillis,
  OutcomeKind,
  ResponseStatus,
  responseStatus,
} from "./Attempt.ts";
import { AttemptId } from "./AttemptId.ts";
import { CheckOutcome } from "./CheckOutcome.ts";
import {
  type Delivery,
  DeliveryStatus,
  DeliveryVia,
  noMachineListening,
  sentNothing,
} from "./Delivery.ts";
import type {
  AttemptRecorded,
  DeliveryEvent,
  RequestCheckedAgain,
} from "./DeliveryEvent.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { ReceivedRequestSummary } from "./ReceivedRequest.ts";
import { Verification } from "./Verification.ts";

// The stages.

/**
 * - `done`: it did its part;
 * - `failed`: it did, and what came of it went wrong;
 * - `waiting`: it has not happened yet, and will;
 * - `idle`: it does nothing for this webhook, and says why.
 */
export const StageState = Schema.Literals([
  "done",
  "failed",
  "waiting",
  "idle",
]);
export type StageState = typeof StageState.Type;

/** The webhook arrived and was stored. A request refused is never stored. */
export const ReceivedStage = Schema.TaggedStruct("Received", {
  state: Schema.Literal("done"),
  at: Schema.DateTimeUtc,
});

/**
 * One check of who sent it: the one made as it arrived, at the arrival,
 * or one made again by hand since, at its own time.
 */
export const VerifyCheck = Schema.Struct({
  at: Schema.DateTimeUtc,
  kind: Schema.Literals(["arrival", "again"]),
  /**
   * The verdict it reached. `null` only for a check made again of a
   * request whose source no longer verifies: it was released unchecked.
   */
  verification: Schema.NullOr(Verification),
  /** What a check made again came to; `null` for the arrival's. */
  outcome: Schema.NullOr(CheckOutcome),
  /** Who asked for a check made again, when that was kept. */
  by: Schema.NullOr(Schema.String),
});
export type VerifyCheck = typeof VerifyCheck.Type;

/**
 * Whether the sender proved who it is: every check in order, the state
 * the last one left it in (`done` verified or released, `failed` held or
 * delivered anyway under `report`), and `idle` when its source does not
 * verify (`notVerified`). Never `waiting`: a request is checked as it
 * arrives.
 */
export const VerifyStage = Schema.TaggedStruct("Verify", {
  state: StageState,
  checks: Schema.Array(VerifyCheck),
  why: Schema.NullOr(Schema.Literal("notVerified")),
});

/** A destination the request was routed to, and how it came to be. */
export const RouteDestination = Schema.Struct({
  deliveryId: DeliveryId,
  destination: Schema.String,
  at: Schema.DateTimeUtc,
  /**
   * `arrival`: routing sent it there as it arrived; `check`: a check
   * made again released it, and routing sent it there then; `replay`: a
   * replay of the request gave it a delivery to a destination connected
   * since.
   */
  by: Schema.Literals(["arrival", "check", "replay"]),
});
export type RouteDestination = typeof RouteDestination.Type;

/**
 * Where routing sent it: `done` with its destinations, `waiting` while it
 * is held (`held`: it is routed only once it passes a check), `idle` when
 * routing sends its source nowhere (`noConnection`).
 */
export const RouteStage = Schema.TaggedStruct("Route", {
  state: StageState,
  /** When it was first routed: the arrival, or a check that released it. */
  at: Schema.NullOr(Schema.DateTimeUtc),
  destinations: Schema.Array(RouteDestination),
  why: Schema.NullOr(Schema.Literals(["held", "noConnection"])),
});

/**
 * How its deliveries stand: `waiting` while any is pending, else `failed`
 * if any failed, else `done` if any was delivered; `idle` with none
 * (`held`, or `unrouted`), or with every one cancelled.
 */
export const DeliverStage = Schema.TaggedStruct("Deliver", {
  state: StageState,
  delivered: Schema.Int,
  failed: Schema.Int,
  pending: Schema.Int,
  /**
   * Cancelled by hand. Absent from a timeline read before deliveries could
   * be, so optional: a client from before skips it.
   */
  cancelled: Schema.optionalKey(Schema.Int),
  why: Schema.NullOr(Schema.Literals(["held", "unrouted"])),
});

/**
 * A stage of the pipeline. The union grows (a filter, a transform), and a
 * client draws a stage it does not know by its title and state alone.
 */
export const Stage = Schema.Union([
  ReceivedStage,
  VerifyStage,
  RouteStage,
  DeliverStage,
]);
export type Stage = typeof Stage.Type;

// A lane's steps.

/** An attempt, in summary: its detail is read on its own. */
export const AttemptStep = Schema.TaggedStruct("Attempt", {
  attemptId: AttemptId,
  number: Schema.Int,
  startedAt: Schema.DateTimeUtc,
  durationMillis: DurationMillis,
  /** Whether the destination answered, timed out, or could not be reached. */
  outcome: OutcomeKind,
  /** The status it answered with, when it answered. */
  status: Schema.NullOr(ResponseStatus),
  /** Where it was sent; `null` for an attempt from before this was kept. */
  url: Schema.NullOr(Schema.String),
  /**
   * Present when nothing was sent: the dispatcher refused the
   * destination's URL (`notSent` in `Delivery.ts`), and this is the reason
   * it recorded. Such an attempt is recorded as unreachable, so without
   * this a reader would take it for a destination that could not be
   * reached.
   */
  notSent: Schema.optionalKey(Schema.String),
});

/**
 * A wait: for a retry after a failed attempt (`retry`), for a machine to
 * take it (`machine`, `dh listen`), or while the environment was paused
 * (`paused`). `to` is `null` while it lasts.
 */
export const WaitedStep = Schema.TaggedStruct("Waited", {
  reason: Schema.Literals(["retry", "machine", "paused"]),
  from: Schema.DateTimeUtc,
  to: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * A retry's wait that the failed attempt's answer asked for with
   * `Retry-After`, longer than the schedule's (`AttemptRecorded`'s
   * `retryAfter`). Absent otherwise.
   */
  retryAfter: Schema.optionalKey(Schema.Literal(true)),
});

/** Replayed by hand: what follows is more of the same delivery. */
export const ReplayedStep = Schema.TaggedStruct("Replayed", {
  at: Schema.DateTimeUtc,
  /** Who asked, when that was kept: a label, as a secret's setter is. */
  by: Schema.NullOr(Schema.String),
});

/**
 * Cancelled by hand: nothing more is sent unless it is replayed, when a
 * `Replayed` step follows.
 */
export const CancelledStep = Schema.TaggedStruct("Cancelled", {
  at: Schema.DateTimeUtc,
  /** Who asked, when that was kept: a label, as a secret's setter is. */
  by: Schema.NullOr(Schema.String),
});

/** Its destination's URL changed in routing: sent there from here on. */
export const RetargetedStep = Schema.TaggedStruct("Retargeted", {
  at: Schema.DateTimeUtc,
  url: Schema.String,
});

/**
 * A pending delivery's next attempt, which the dispatcher makes at `at`
 * (or as soon as it can, when that has passed).
 */
export const NextStep = Schema.TaggedStruct("Next", {
  at: Schema.DateTimeUtc,
  /** It is when the last answer's `Retry-After` asked, as `Waited` says. */
  retryAfter: Schema.optionalKey(Schema.Literal(true)),
});

/**
 * The delivery failed here: its attempts used up (`attempts`, how many
 * since it was last opened), or a machine's delivery no machine took
 * within the hour, none listening (`noMachineListening`) or one listening
 * that did not take it (`machineDidNotTake`). A replay may open it again.
 */
export const EndedStep = Schema.TaggedStruct("Ended", {
  at: Schema.DateTimeUtc,
  reason: Schema.Literals([
    "attempts",
    "noMachineListening",
    "machineDidNotTake",
  ]),
  attempts: Schema.Int,
});

/**
 * Attempts left out of a long lane (`maxFirstAttempts`,
 * `maxLastAttempts`), and everything between them: one break, saying how
 * many.
 */
export const FoldedStep = Schema.TaggedStruct("Folded", {
  attempts: Schema.Int,
  from: Schema.DateTimeUtc,
  to: Schema.DateTimeUtc,
});

/** A step of a lane. The union grows: a client skips one it does not know. */
export const Step = Schema.Union([
  AttemptStep,
  WaitedStep,
  ReplayedStep,
  CancelledStep,
  RetargetedStep,
  NextStep,
  EndedStep,
  FoldedStep,
]);
export type Step = typeof Step.Type;

/** One delivery, from when it was created, step by step. */
export const Lane = Schema.Struct({
  deliveryId: DeliveryId,
  destination: Schema.String,
  /** Where its next attempt goes: its destination's URL as last sent. */
  url: Schema.String,
  via: DeliveryVia,
  status: DeliveryStatus,
  createdAt: Schema.DateTimeUtc,
  /**
   * How many attempts it has drawn, those folded away included. A
   * machine's delivery given up by the sweep is drawn as its end, not as
   * an attempt, so this can be fewer than `attemptCount`.
   */
  attempts: Schema.Int,
  /**
   * How many attempts the environment counts for it (`Delivery.attemptCount`):
   * what a replay of it confirms. Absent from a timeline read from a
   * server from before it was given.
   */
  attemptCount: Schema.optionalKey(Schema.Int),
  steps: Schema.Array(Step),
});
export type Lane = typeof Lane.Type;

export const RequestTimeline = Schema.Struct({
  request: ReceivedRequestSummary,
  /** Received, Verify, Route and Deliver, in that order. */
  stages: Schema.Array(Stage),
  /** A lane per delivery, in the order they were created. */
  lanes: Schema.Array(Lane),
});
export type RequestTimeline = typeof RequestTimeline.Type;

/** A long lane keeps its first this many attempts... */
export const maxFirstAttempts = 10;
/** ...and its last this many, and folds the rest into one break. */
export const maxLastAttempts = 40;

/** What a timeline is folded from. */
export interface TimelineInput {
  readonly request: ReceivedRequestSummary;
  /** Each delivery the request has, with its attempts. */
  readonly deliveries: ReadonlyArray<{
    readonly delivery: Delivery;
    readonly attempts: ReadonlyArray<Attempt>;
  }>;
  /**
   * The change log's events about the request and its deliveries, in the
   * order they were written.
   */
  readonly events: ReadonlyArray<DeliveryEvent>;
  /** Since when the environment is paused, or `null` when it is not. */
  readonly pausedSince: DateTime.Utc | null;
}

const later = (a: DateTime.Utc, b: DateTime.Utc): DateTime.Utc =>
  DateTime.isGreaterThan(b, a) ? b : a;

const endOf = (attempt: {
  readonly startedAt: DateTime.Utc;
  readonly durationMillis: number;
}): DateTime.Utc =>
  DateTime.addDuration(
    attempt.startedAt,
    Duration.millis(attempt.durationMillis),
  );

// The stages, from the request, its checks and its deliveries.

const verifyStage = (
  request: ReceivedRequestSummary,
  events: ReadonlyArray<DeliveryEvent>,
): typeof VerifyStage.Type => {
  const arrival = events.find(
    (event) =>
      event._tag === "RequestReceived" && event.requestId === request.id,
  );
  const again = events.filter(
    (event): event is RequestCheckedAgain =>
      event._tag === "RequestCheckedAgain" && event.requestId === request.id,
  );
  // The arrival's verdict is the event's: a check made again stores its
  // own over the request's. An event from before verdicts were kept had
  // none, and then the request's is the arrival's if it was never checked
  // again.
  const atArrival =
    arrival?._tag === "RequestReceived" && arrival.verification !== undefined
      ? arrival.verification
      : again.length === 0
        ? request.verification
        : null;
  const checks: Array<VerifyCheck> = [
    ...(atArrival === null
      ? []
      : [
          {
            at: request.receivedAt,
            kind: "arrival" as const,
            verification: atArrival,
            outcome: null,
            by: null,
          },
        ]),
    ...again.map((check) => ({
      at: check.occurredAt,
      kind: "again" as const,
      verification: check.verification,
      outcome: check.outcome,
      by: check.by ?? null,
    })),
  ];
  const last = checks.at(-1);
  if (last === undefined) {
    return VerifyStage.make({ state: "idle", checks, why: "notVerified" });
  }
  return VerifyStage.make({
    state: last.verification?.status === "failed" ? "failed" : "done",
    checks,
    why: null,
  });
};

type RouteCause = RouteDestination["by"];

/**
 * What made each delivery whose creation is in the log, read from the
 * log's order: a delivery is created in the write of what caused it, after
 * that write's own event. The arrival writes `RequestReceived` and then
 * its deliveries, a check that releases writes `RequestCheckedAgain` and
 * then its, and a replay writes a `DeliveryReplayed` for each delivery it
 * reopens and then those it adds. A replay that reopens nothing writes no
 * event of its own before them, so a creation is put down to the arrival
 * or a check only when it carries that event's moment (the one `now` of
 * the write); after any other event, or at another moment, a replay made
 * it. (A replay that adds a delivery in the very millisecond of the write
 * before it, with nothing between, cannot be told from that write.)
 */
const causesOf = (
  request: ReceivedRequestSummary,
  events: ReadonlyArray<DeliveryEvent>,
): Map<string, RouteCause> => {
  const causes = new Map<string, RouteCause>();
  let cause: { readonly by: RouteCause; readonly at: DateTime.Utc } | null =
    null;
  for (const event of events) {
    switch (event._tag) {
      case "RequestReceived":
        cause =
          event.requestId === request.id
            ? { by: "arrival", at: event.occurredAt }
            : null;
        break;
      case "RequestCheckedAgain":
        cause =
          event.requestId === request.id && event.outcome !== "held"
            ? { by: "check", at: event.occurredAt }
            : null;
        break;
      case "DeliveryCreated":
        if (event.requestId === request.id) {
          causes.set(
            event.deliveryId,
            cause !== null && DateTime.Equivalence(cause.at, event.occurredAt)
              ? cause.by
              : "replay",
          );
        }
        break;
      default:
        cause = null;
        break;
    }
  }
  return causes;
};

const routeStage = (
  request: ReceivedRequestSummary,
  deliveries: ReadonlyArray<Delivery>,
  events: ReadonlyArray<DeliveryEvent>,
): typeof RouteStage.Type => {
  const causes = causesOf(request, events);
  const released = events.flatMap((event) =>
    event._tag === "RequestCheckedAgain" &&
    event.requestId === request.id &&
    event.outcome !== "held"
      ? [event.occurredAt]
      : [],
  );
  const destinations = [...deliveries]
    .sort(
      (a, b) =>
        DateTime.toEpochMillis(a.createdAt) -
        DateTime.toEpochMillis(b.createdAt),
    )
    .map((delivery) => ({
      deliveryId: delivery.id,
      destination: delivery.destination,
      at: delivery.createdAt,
      // A delivery whose creation is not in the log is told by its time:
      // made at the arrival, or at a check that released it, or else by
      // a replay.
      by:
        causes.get(delivery.id) ??
        (DateTime.Equivalence(delivery.createdAt, request.receivedAt)
          ? ("arrival" as const)
          : released.some((at) => DateTime.Equivalence(at, delivery.createdAt))
            ? ("check" as const)
            : ("replay" as const)),
    }));
  const first = destinations[0];
  if (first !== undefined) {
    return RouteStage.make({
      state: "done",
      at: first.at,
      destinations,
      why: null,
    });
  }
  return request.held
    ? RouteStage.make({ state: "waiting", at: null, destinations, why: "held" })
    : RouteStage.make({
        state: "idle",
        at: null,
        destinations,
        why: "noConnection",
      });
};

const deliverStage = (
  request: ReceivedRequestSummary,
  deliveries: ReadonlyArray<Delivery>,
): typeof DeliverStage.Type => {
  const count = (status: DeliveryStatus) =>
    deliveries.filter((delivery) => delivery.status === status).length;
  const counts = {
    delivered: count("delivered"),
    failed: count("failed"),
    pending: count("pending"),
    cancelled: count("cancelled"),
  };
  if (deliveries.length === 0) {
    return DeliverStage.make({
      state: "idle",
      ...counts,
      why: request.held ? "held" : "unrouted",
    });
  }
  return DeliverStage.make({
    state:
      counts.pending > 0
        ? "waiting"
        : counts.failed > 0
          ? "failed"
          : counts.delivered > 0
            ? "done"
            : "idle",
    ...counts,
    why: null,
  });
};

// A lane, from its delivery, attempts and events.

/** What a lane is walked through: the log's order, attempts in their place. */
type Happening =
  | {
      readonly _tag: "Attempt";
      readonly attempt: Attempt;
      readonly recorded: AttemptRecorded | undefined;
    }
  | {
      readonly _tag: "Replayed";
      readonly at: DateTime.Utc;
      readonly by: string | null;
    }
  | {
      readonly _tag: "Cancelled";
      readonly at: DateTime.Utc;
      readonly by: string | null;
    }
  | {
      readonly _tag: "Retargeted";
      readonly at: DateTime.Utc;
      readonly url: string;
    }
  | { readonly _tag: "Resumed"; readonly at: DateTime.Utc };

const happenings = (
  delivery: Delivery,
  attempts: ReadonlyArray<Attempt>,
  events: ReadonlyArray<DeliveryEvent>,
): Array<Happening> => {
  const byId = new Map(attempts.map((attempt) => [attempt.id, attempt]));
  const placed = new Set<string>();
  const walked: Array<Happening> = [];
  for (const event of events) {
    if (
      event._tag === "RequestReceived" ||
      event._tag === "RequestCheckedAgain"
    ) {
      continue;
    }
    if (event.deliveryId !== delivery.id) {
      continue;
    }
    switch (event._tag) {
      case "AttemptRecorded": {
        const attempt = byId.get(event.attemptId);
        if (attempt !== undefined && !placed.has(attempt.id)) {
          placed.add(attempt.id);
          walked.push({ _tag: "Attempt", attempt, recorded: event });
        }
        break;
      }
      case "DeliveryReplayed":
        walked.push({
          _tag: "Replayed",
          at: event.occurredAt,
          by: event.by ?? null,
        });
        break;
      case "DeliveryCancelled":
        walked.push({
          _tag: "Cancelled",
          at: event.occurredAt,
          by: event.by ?? null,
        });
        break;
      case "DeliveryRetargeted":
        walked.push({
          _tag: "Retargeted",
          at: event.occurredAt,
          url: event.url,
        });
        break;
      case "DeliveryResumed":
        walked.push({ _tag: "Resumed", at: event.occurredAt });
        break;
      // Created, queued again, waiting for or offered to a machine: how
      // we work, or what the rows already say.
      default:
        break;
    }
  }
  // An attempt whose event is not in the log goes in by its number.
  for (const attempt of attempts) {
    if (placed.has(attempt.id)) {
      continue;
    }
    const before = walked.findIndex(
      (happening) =>
        happening._tag === "Attempt" &&
        happening.attempt.number > attempt.number,
    );
    const unplaced: Happening = {
      _tag: "Attempt",
      attempt,
      recorded: undefined,
    };
    if (before === -1) {
      walked.push(unplaced);
    } else {
      walked.splice(before, 0, unplaced);
    }
  }
  return walked;
};

const laneOf = (
  delivery: Delivery,
  attempts: ReadonlyArray<Attempt>,
  events: ReadonlyArray<DeliveryEvent>,
  pausedSince: DateTime.Utc | null,
): Lane => {
  const steps: Array<Step> = [];
  /** The latest moment the lane has reached. */
  let last = delivery.createdAt;
  /** When a machine could last take it: created, replayed, resumed. */
  let readyFrom = delivery.createdAt;
  /** The end of a failed attempt whose retry is owed. */
  let retryFrom: DateTime.Utc | null = null;
  /** That retry's wait is what the attempt's `Retry-After` asked. */
  let retryAsked = false;
  /** Attempts since it was created or last replayed. */
  let sinceOpened = 0;
  let made = 0;

  const wait = (
    reason: "retry" | "machine" | "paused",
    from: DateTime.Utc,
    to: DateTime.Utc | null,
  ) => {
    if (to === null || DateTime.isGreaterThan(to, from)) {
      steps.push(
        WaitedStep.make({
          reason,
          from,
          to,
          ...(reason === "retry" && retryAsked
            ? { retryAfter: true as const }
            : {}),
        }),
      );
    }
  };

  const walked = happenings(delivery, attempts, events);
  walked.forEach((happening, index) => {
    switch (happening._tag) {
      case "Attempt": {
        const { attempt, recorded } = happening;
        // The sweep giving up a machine's delivery is how its lane ends,
        // not an attempt. The dispatcher refusing a URL (also nothing
        // sent) is drawn as the attempt it is recorded as, said below.
        if (!delivery.isDispatched && sentNothing(delivery, attempt)) {
          wait("machine", readyFrom, attempt.startedAt);
          steps.push(
            EndedStep.make({
              at: attempt.startedAt,
              reason:
                attempt.outcome._tag === "Unreachable" &&
                attempt.outcome.reason === noMachineListening
                  ? "noMachineListening"
                  : "machineDidNotTake",
              attempts: sinceOpened,
            }),
          );
          last = later(last, attempt.startedAt);
          return;
        }
        if (retryFrom !== null) {
          wait("retry", retryFrom, attempt.startedAt);
          retryFrom = null;
        } else if (!delivery.isDispatched) {
          wait("machine", readyFrom, attempt.startedAt);
        }
        steps.push(
          AttemptStep.make({
            attemptId: attempt.id,
            number: attempt.number,
            startedAt: attempt.startedAt,
            durationMillis: attempt.durationMillis,
            outcome: attempt.outcome._tag,
            status: responseStatus(attempt.outcome),
            url: attempt.url,
            ...(delivery.isDispatched &&
            attempt.outcome._tag === "Unreachable" &&
            sentNothing(delivery, attempt)
              ? { notSent: attempt.outcome.reason }
              : {}),
          }),
        );
        made += 1;
        sinceOpened += 1;
        const end = endOf(attempt);
        last = later(last, end);
        // How it left the delivery: as its event says, or, for one
        // whose event is not in the log, as what followed it says.
        const after =
          recorded?.deliveryStatus ??
          (walked.slice(index + 1).some((next) => next._tag === "Attempt")
            ? "pending"
            : delivery.status);
        if (after === "pending") {
          retryFrom = end;
          retryAsked = recorded?.retryAfter === true;
        } else if (after === "failed") {
          steps.push(
            EndedStep.make({
              at: end,
              reason: "attempts",
              attempts: sinceOpened,
            }),
          );
        }
        return;
      }
      case "Replayed":
        // A replay brings a retry forward: its wait ends here. Asked for
        // while the environment is paused, the retry's wait ended when the
        // pause began, and the pause goes on across the replay.
        if (retryFrom !== null) {
          if (
            pausedSince !== null &&
            DateTime.isLessThan(pausedSince, happening.at)
          ) {
            const pauseFrom = later(pausedSince, last);
            wait("retry", retryFrom, pauseFrom);
            wait("paused", pauseFrom, happening.at);
          } else {
            wait("retry", retryFrom, happening.at);
          }
          retryFrom = null;
        }
        steps.push(ReplayedStep.make({ at: happening.at, by: happening.by }));
        readyFrom = happening.at;
        sinceOpened = 0;
        last = later(last, happening.at);
        return;
      case "Cancelled":
        // A cancel ends what it was waiting for: a retry's wait, or a
        // machine to take it. Paused, the pause began before it.
        if (
          pausedSince !== null &&
          DateTime.isLessThan(pausedSince, happening.at)
        ) {
          const pauseFrom = later(pausedSince, last);
          if (retryFrom !== null) {
            wait("retry", retryFrom, pauseFrom);
          } else if (!delivery.isDispatched) {
            wait("machine", readyFrom, pauseFrom);
          }
          wait("paused", pauseFrom, happening.at);
        } else if (retryFrom !== null) {
          wait("retry", retryFrom, happening.at);
        } else if (!delivery.isDispatched) {
          wait("machine", readyFrom, happening.at);
        }
        retryFrom = null;
        steps.push(CancelledStep.make({ at: happening.at, by: happening.by }));
        last = later(last, happening.at);
        return;
      case "Retargeted":
        steps.push(
          RetargetedStep.make({ at: happening.at, url: happening.url }),
        );
        last = later(last, happening.at);
        return;
      case "Resumed":
        // When the pause began is not kept once it has ended.
        wait("paused", last, happening.at);
        readyFrom = happening.at;
        last = later(last, happening.at);
        return;
    }
  });

  if (delivery.isPending) {
    if (pausedSince !== null) {
      const pauseFrom = later(pausedSince, last);
      if (retryFrom !== null) {
        const due = DateTime.isLessThan(delivery.readyAt, pauseFrom)
          ? delivery.readyAt
          : pauseFrom;
        wait("retry", retryFrom, due);
      } else if (!delivery.isDispatched) {
        wait("machine", delivery.readyAt, pauseFrom);
      }
      wait("paused", pauseFrom, null);
    } else if (delivery.isDispatched) {
      if (retryFrom !== null) {
        wait("retry", retryFrom, delivery.readyAt);
      }
      steps.push(
        NextStep.make({
          at: delivery.readyAt,
          ...(retryFrom !== null && retryAsked
            ? { retryAfter: true as const }
            : {}),
        }),
      );
    } else {
      wait("machine", delivery.readyAt, null);
    }
  }

  return {
    deliveryId: delivery.id,
    destination: delivery.destination,
    url: delivery.url,
    via: delivery.via,
    status: delivery.status,
    createdAt: delivery.createdAt,
    attempts: made,
    attemptCount: delivery.attemptCount,
    steps: folded(steps),
  };
};

/**
 * A lane with more than `maxFirstAttempts` and `maxLastAttempts` attempts
 * keeps those, and everything between them becomes one `Folded` break.
 */
export const folded = (steps: ReadonlyArray<Step>): Array<Step> => {
  const at = steps.flatMap((step, index) =>
    step._tag === "Attempt" ? [index] : [],
  );
  const leftOut = at.length - maxFirstAttempts - maxLastAttempts;
  if (leftOut <= 0) {
    return [...steps];
  }
  const lastKept = at[maxFirstAttempts - 1];
  const nextKept = at[at.length - maxLastAttempts];
  const before = lastKept === undefined ? undefined : steps[lastKept];
  const after = nextKept === undefined ? undefined : steps[nextKept];
  if (
    lastKept === undefined ||
    nextKept === undefined ||
    before?._tag !== "Attempt" ||
    after?._tag !== "Attempt"
  ) {
    return [...steps];
  }
  return [
    ...steps.slice(0, lastKept + 1),
    FoldedStep.make({
      attempts: leftOut,
      from: endOf(before),
      // Two attempts' starts are their senders' clocks, which may disagree:
      // the break is never drawn backwards.
      to: later(endOf(before), after.startedAt),
    }),
    ...steps.slice(nextKept),
  ];
};

/** The timeline of a request, from all that is kept of it. */
export const fold = (input: TimelineInput): RequestTimeline => {
  const deliveries = [...input.deliveries].sort((a, b) =>
    a.delivery.id < b.delivery.id ? -1 : a.delivery.id > b.delivery.id ? 1 : 0,
  );
  const rows = deliveries.map(({ delivery }) => delivery);
  return {
    request: input.request,
    stages: [
      ReceivedStage.make({ state: "done", at: input.request.receivedAt }),
      verifyStage(input.request, input.events),
      routeStage(input.request, rows, input.events),
      deliverStage(input.request, rows),
    ],
    lanes: deliveries.map(({ delivery, attempts }) =>
      laneOf(
        delivery,
        [...attempts].sort((a, b) => a.number - b.number),
        input.events,
        input.pausedSince,
      ),
    ),
  };
};
