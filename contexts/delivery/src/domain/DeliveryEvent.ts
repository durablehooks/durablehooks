/**
 * The facts this context records, in the order they happened. Each one is
 * written to its environment's change log in the same transaction as the
 * change it describes, so anything built later (live views, exports, another
 * store) can follow the log and never miss or invent a change.
 *
 * A dispatcher's claim on a delivery is not here. It is a lock, not a fact
 * about the delivery: it ends in an attempt, which is recorded, or lapses.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Option, Schema } from "effect";
import { type Attempt, responseStatus, succeeded } from "./Attempt.ts";
import { AttemptId } from "./AttemptId.ts";
import { type Delivery, DeliveryStatus } from "./Delivery.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { HttpMethod } from "./HttpMethod.ts";
import {
  type ReceivedRequest,
  ReceivedRequestSummary,
} from "./ReceivedRequest.ts";
import { RequestId } from "./RequestId.ts";
import * as RetryAfter from "./RetryAfter.ts";
import { CheckOutcome } from "./CheckOutcome.ts";
import { Verification } from "./Verification.ts";

/**
 * A sender delivered a webhook and it was stored. It carries every field of
 * the request's summary, under the event's own names, so a watcher can say
 * what arrived without reading the request (and its body) back.
 */
export class RequestReceived extends Schema.TaggedClass<RequestReceived>()(
  "RequestReceived",
  {
    requestId: RequestId,
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    method: HttpMethod,
    path: Schema.String,
    bodySize: Schema.Int,
    /**
     * The summary's `query`, `source` and `contentType`. Missing from
     * events recorded before they were added, so optional: the log is
     * never rewritten. A reader that needs them reads the request.
     */
    query: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(Schema.NullOr(Schema.String)),
    contentType: Schema.optionalKey(Schema.NullOr(Schema.String)),
    /**
     * The request's verdict, whole, so a watcher can say it without
     * reading the request: `null` when its source does not verify. Missing
     * from events recorded before verdicts were, which had none.
     */
    verification: Schema.optionalKey(Schema.NullOr(Verification)),
    /** Whether it is a test event. Missing from events before: not one. */
    test: Schema.optionalKey(Schema.Boolean),
    /**
     * Its event type (`EventType.ts`), so `dh tail` can say what arrived.
     * Missing from events recorded before event types were read, which
     * had none. A client from before skips it, as it skips any field it
     * does not know.
     */
    eventType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
) {
  static of(request: ReceivedRequest): RequestReceived {
    const summary = request.summary;
    return new RequestReceived({
      requestId: summary.id,
      environmentId: summary.environmentId,
      occurredAt: summary.receivedAt,
      method: summary.method,
      path: summary.path,
      bodySize: summary.bodySize,
      query: summary.query,
      source: summary.source,
      contentType: summary.contentType,
      verification: summary.verification,
      test: summary.test,
      eventType: summary.eventType,
    });
  }

  /**
   * The request's summary, exactly as `ReceivedRequest.summary` gives it,
   * when the event carries all of it: `None` for one recorded before
   * `query`, `source` and `contentType` were. One recorded before verdicts
   * were had none, and was no test event.
   */
  get summary(): Option.Option<ReceivedRequestSummary> {
    const { query, source, contentType } = this;
    if (
      query === undefined ||
      source === undefined ||
      contentType === undefined
    ) {
      return Option.none();
    }
    return Option.some(
      new ReceivedRequestSummary({
        id: this.requestId,
        environmentId: this.environmentId,
        receivedAt: this.occurredAt,
        method: this.method,
        path: this.path,
        query,
        source,
        contentType,
        bodySize: this.bodySize,
        verification: this.verification ?? null,
        test: this.test ?? false,
        eventType: this.eventType ?? null,
      }),
    );
  }
}

/**
 * Who asked for something done by hand (a replay, a check made again): a
 * label of the caller, as the API Worker makes one for whoever sets a
 * secret (a person's account, an API key, or `anyone` with sign-in off).
 * A label only, which nothing checks. Missing from events recorded before
 * it was kept, and from those whose caller gave none: the timeline then
 * says only when.
 */
const ByField = Schema.optionalKey(Schema.String);

/**
 * A held request was checked again, against what its source says now
 * (docs/signatures.md, "Checking again"): it passed and was given its
 * deliveries (`verified`), its source no longer holds what fails and it
 * was given them anyway (`released`), or it failed again and is still
 * held (`held`), its verdict now this check's. Its deliveries' own
 * `DeliveryCreated` follow it in the log. It carries the verdict whole,
 * as `RequestReceived` does, so a watcher can say why without a read.
 */
export class RequestCheckedAgain extends Schema.TaggedClass<RequestCheckedAgain>()(
  "RequestCheckedAgain",
  {
    requestId: RequestId,
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    source: Schema.NullOr(Schema.String),
    outcome: CheckOutcome,
    /** The verdict stored now: `null` when its source no longer verifies. */
    verification: Schema.NullOr(Verification),
    /** How many deliveries this check gave it: none while it is held. */
    deliveries: Schema.Int,
    by: ByField,
  },
) {
  static of(
    request: Pick<ReceivedRequest, "id" | "environmentId" | "source">,
    verification: Verification | null,
    outcome: CheckOutcome,
    deliveries: number,
    occurredAt: DateTime.Utc,
    by?: string,
  ): RequestCheckedAgain {
    return new RequestCheckedAgain({
      requestId: request.id,
      environmentId: request.environmentId,
      occurredAt,
      source: request.source,
      outcome,
      verification,
      deliveries,
      ...(by === undefined ? {} : { by }),
    });
  }
}

/** A request was routed to a destination: it is now owed a delivery. */
export class DeliveryCreated extends Schema.TaggedClass<DeliveryCreated>()(
  "DeliveryCreated",
  {
    deliveryId: DeliveryId,
    environmentId: EnvironmentId,
    requestId: RequestId,
    occurredAt: Schema.DateTimeUtc,
    destination: Schema.String,
    url: Schema.String,
  },
) {
  static of(delivery: Delivery): DeliveryCreated {
    return new DeliveryCreated({
      deliveryId: delivery.id,
      environmentId: delivery.environmentId,
      requestId: delivery.requestId,
      occurredAt: delivery.createdAt,
      destination: delivery.destination,
      url: delivery.url,
    });
  }
}

/**
 * A delivery was still pending when it fell due, so it was put on the queue
 * again: its earlier message was lost, or is waiting behind a backlog.
 */
export class DeliveryRequeued extends Schema.TaggedClass<DeliveryRequeued>()(
  "DeliveryRequeued",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    /** When it is due again, should it still be pending then. */
    nextDueAt: Schema.NullOr(Schema.DateTimeUtc),
  },
) {
  static of(delivery: Delivery, occurredAt: DateTime.Utc): DeliveryRequeued {
    return new DeliveryRequeued({
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
      nextDueAt: delivery.dueAt,
    });
  }
}

/**
 * A delivery a machine sends fell due while no machine was listening, so
 * it waits for one until `until`, and is given up then if it is still
 * pending.
 */
export class DeliveryWaitingForMachine extends Schema.TaggedClass<DeliveryWaitingForMachine>()(
  "DeliveryWaitingForMachine",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    until: Schema.DateTimeUtc,
  },
) {
  static of(
    delivery: Delivery,
    until: DateTime.Utc,
    occurredAt: DateTime.Utc,
  ): DeliveryWaitingForMachine {
    return new DeliveryWaitingForMachine({
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
      until,
    });
  }
}

/**
 * A delivery a machine sends fell due while a machine was listening, and
 * the machine was told there is work. It is looked at again at
 * `nextDueAt`, should it still be pending then.
 */
export class DeliveryOfferedToMachine extends Schema.TaggedClass<DeliveryOfferedToMachine>()(
  "DeliveryOfferedToMachine",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    nextDueAt: Schema.DateTimeUtc,
  },
) {
  static of(
    delivery: Delivery,
    nextDueAt: DateTime.Utc,
    occurredAt: DateTime.Utc,
  ): DeliveryOfferedToMachine {
    return new DeliveryOfferedToMachine({
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
      nextDueAt,
    });
  }
}

/**
 * A delivery a machine sends was owed while its environment was paused,
 * and is ready again from when the environment was resumed: its wait for
 * a machine starts again then.
 */
export class DeliveryResumed extends Schema.TaggedClass<DeliveryResumed>()(
  "DeliveryResumed",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
  },
) {
  static of(delivery: Delivery, occurredAt: DateTime.Utc): DeliveryResumed {
    return new DeliveryResumed({
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
    });
  }
}

/**
 * A delivery was handed out after its destination had been given a new URL
 * or timeout in routing, and takes them from this attempt on. The attempts
 * made before keep the URL they went to.
 */
export class DeliveryRetargeted extends Schema.TaggedClass<DeliveryRetargeted>()(
  "DeliveryRetargeted",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    previousUrl: Schema.String,
    url: Schema.String,
    previousTimeoutSeconds: Schema.Int,
    timeoutSeconds: Schema.Int,
  },
) {
  static of(
    before: Delivery,
    after: Delivery,
    occurredAt: DateTime.Utc,
  ): DeliveryRetargeted {
    return new DeliveryRetargeted({
      deliveryId: after.id,
      requestId: after.requestId,
      environmentId: after.environmentId,
      occurredAt,
      previousUrl: before.url,
      url: after.url,
      previousTimeoutSeconds: before.timeoutSeconds,
      timeoutSeconds: after.timeoutSeconds,
    });
  }
}

/**
 * A delivery was replayed by hand: settled, or waiting for a retry, it is
 * pending again and ready now, at the start of its retry schedule. Its next
 * attempt is another of its own.
 */
export class DeliveryReplayed extends Schema.TaggedClass<DeliveryReplayed>()(
  "DeliveryReplayed",
  {
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    /** What it was before the replay: `pending` if it was waiting. */
    previousStatus: DeliveryStatus,
    /** When it is due a check, should it still be pending then. */
    nextDueAt: Schema.NullOr(Schema.DateTimeUtc),
    by: ByField,
  },
) {
  static of(
    before: Delivery,
    after: Delivery,
    occurredAt: DateTime.Utc,
    by?: string,
  ): DeliveryReplayed {
    return new DeliveryReplayed({
      deliveryId: after.id,
      requestId: after.requestId,
      environmentId: after.environmentId,
      occurredAt,
      previousStatus: before.status,
      nextDueAt: after.dueAt,
      ...(by === undefined ? {} : { by }),
    });
  }
}

/**
 * A delivery was cancelled by hand: it was pending and nobody held it, and
 * nothing more is sent unless it is replayed. Counted as neither delivered
 * nor failed. `by` is who asked, as on a replay.
 */
export class DeliveryCancelled extends Schema.TaggedClass<DeliveryCancelled>()(
  "DeliveryCancelled",
  {
    deliveryId: DeliveryId,
    requestId: RequestId,
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    /** How many attempts it had had, none if it was never tried. */
    attempts: Schema.Int,
    by: ByField,
  },
) {
  static of(
    delivery: Delivery,
    occurredAt: DateTime.Utc,
    by?: string,
  ): DeliveryCancelled {
    return new DeliveryCancelled({
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
      attempts: delivery.attemptCount,
      ...(by === undefined ? {} : { by }),
    });
  }
}

/** A delivery was tried, and this is how it left the delivery. */
export class AttemptRecorded extends Schema.TaggedClass<AttemptRecorded>()(
  "AttemptRecorded",
  {
    attemptId: AttemptId,
    deliveryId: DeliveryId,
    /**
     * The request the delivery is for, so a watcher can tell which
     * request's page a change touches. Missing from rows written before it
     * was added, so optional: the log is never rewritten.
     */
    requestId: Schema.optionalKey(RequestId),
    environmentId: EnvironmentId,
    occurredAt: Schema.DateTimeUtc,
    number: Schema.Int,
    succeeded: Schema.Boolean,
    responseStatus: Schema.NullOr(Schema.Int),
    deliveryStatus: DeliveryStatus,
    /**
     * The delivery's destination, and where this attempt was sent, so a
     * watcher can say the attempt from its row alone, whatever the
     * delivery has done since (`dh tail`). Missing from events recorded
     * before they were added, so optional: the log is never rewritten. A
     * client from before skips them, as it skips any field it does not
     * know.
     */
    destination: Schema.optionalKey(Schema.String),
    url: Schema.optionalKey(Schema.String),
    /**
     * When the next attempt is to be made, if the delivery stays pending
     * for a retry. `null` when this attempt settled it. Missing from
     * events recorded before retries, so optional: the log is never
     * rewritten.
     */
    nextAttemptAt: Schema.optionalKey(Schema.NullOr(Schema.DateTimeUtc)),
    /**
     * `true` when the wait until `nextAttemptAt` is what the answer's
     * `Retry-After` asked, longer than the schedule's. Absent otherwise, and
     * from events recorded before it was honoured.
     */
    retryAfter: Schema.optionalKey(Schema.Literal(true)),
  },
) {
  static of(
    delivery: Delivery,
    attempt: Attempt,
    occurredAt: DateTime.Utc,
  ): AttemptRecorded {
    return new AttemptRecorded({
      attemptId: attempt.id,
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      environmentId: delivery.environmentId,
      occurredAt,
      number: attempt.number,
      succeeded: succeeded(attempt.outcome),
      responseStatus: responseStatus(attempt.outcome),
      deliveryStatus: delivery.status,
      destination: delivery.destination,
      url: attempt.url ?? delivery.url,
      nextAttemptAt: delivery.nextAttemptAt,
      ...(waitedAsAsked(delivery, attempt, occurredAt)
        ? { retryAfter: true as const }
        : {}),
    });
  }
}

/**
 * Whether the delivery's wait after this attempt, recorded at `at`, is
 * the one its answer's `Retry-After` asked: `afterAttempt` takes the longer
 * of that and the schedule's, so it is when the retry falls exactly where
 * the header put it.
 */
const waitedAsAsked = (
  delivery: Delivery,
  attempt: Attempt,
  at: DateTime.Utc,
): boolean => {
  if (!delivery.isPending || delivery.attemptCount !== attempt.number) {
    return false;
  }
  const asked = RetryAfter.asked(attempt.outcome, at);
  return (
    Option.isSome(asked) &&
    Duration.toMillis(asked.value) > 0 &&
    DateTime.toEpochMillis(delivery.readyAt) ===
      DateTime.toEpochMillis(at) + Duration.toMillis(asked.value)
  );
};

/** Every event of this context. */
export const DeliveryEvent = Schema.Union([
  RequestReceived,
  RequestCheckedAgain,
  DeliveryCreated,
  DeliveryRequeued,
  DeliveryWaitingForMachine,
  DeliveryOfferedToMachine,
  DeliveryResumed,
  DeliveryRetargeted,
  DeliveryReplayed,
  DeliveryCancelled,
  AttemptRecorded,
]);
export type DeliveryEvent = typeof DeliveryEvent.Type;

/** The identifier of the thing an event is about. */
export const subjectId = (event: DeliveryEvent): string =>
  event._tag === "RequestReceived" || event._tag === "RequestCheckedAgain"
    ? event.requestId
    : event.deliveryId;
