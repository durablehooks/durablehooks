/**
 * What `dh tail` does with each frame and each close of its watcher's
 * socket (docs/relay.md, section 1, "Watchers"), and what it prints. Pure,
 * so every case is tested in a table; `Tail.ts` holds the socket and does
 * what these rules say.
 *
 * The environment tells a watcher each row of its change log, in order,
 * numbered. Tail remembers only the number of the last row it was told
 * (`Cursor`), connects again from there, and skips a row it has had: two
 * of the object's publishes can send one twice. It starts from now, so what
 * was there before it started is not shown: that is what
 * `dh requests list` is for.
 *
 * A `RequestReceived` carries all of the request's summary, so its line is
 * printed from the row (`Print`) and nothing is read. Only a row written
 * before the event carried `query`, `source` and `contentType` (by an older
 * server, reached by resuming across a deploy) lacks them: then tail reads
 * the request over the API (`Show`), as it always did. An `AttemptRecorded`
 * carries the attempt as it left the delivery (its number, its outcome,
 * the status it left, when the next is) and where it went, so its line is
 * printed from the row too: never from the delivery read later, which may
 * have moved on (another attempt, a replay) by the time it is read. Only
 * a row written before the event carried `destination` and `url` is
 * read, for those alone: the attempt is still said as its row says it.
 * Every attempt is recorded through one path, a sender's report and the
 * sweep giving up alike, so every way a delivery settles comes as an
 * `AttemptRecorded`. A held request checked again (`RequestCheckedAgain`)
 * carries its outcome and its verdict whole, so its line is printed from
 * the row: delivered, or still held and why. An issue opening and being
 * resolved (`IssueOpened`, `IssueResolved`) carry all their line says, so
 * they are printed from the row too, and so does a delivery cancelled by
 * hand (`DeliveryCancelled`). A `dh` from before cancels skips its row. The other kinds, and any this build
 * does not know, print nothing: a secret set, rolled or removed
 * (`SecretSet`, `SecretRolled`, `SecretRemoved`) and an issue acknowledged
 * among them, for now. A `dh` from before issues skips their rows, as it
 * skips any kind it does not know.
 *
 * Closes: as every relay socket (`RelayRules.ts`), and 4005, the
 * environment has as many watchers as it allows, stops it.
 */
import {
  type Change,
  CloseCode,
  eventOf,
  watcherLimit,
  type WatchDown,
} from "@durablehooks/api/Relay";
import { CheckOutcome } from "@durablehooks/delivery/domain/CheckOutcome";
import {
  type Delivery,
  DeliveryStatus,
} from "@durablehooks/delivery/domain/Delivery";
import {
  type AttemptRecorded,
  DeliveryCancelled,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import {
  IssueOpened,
  IssueResolved,
} from "@durablehooks/delivery/domain/IssueEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import {
  type ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Option, Schema } from "effect";
import * as RelayRules from "./RelayRules.ts";

/**
 * A delivery as one attempt left it, said from that attempt's row in the
 * change log, under the names `Delivery` gives the same facts: what came
 * of it (`status`, `responseStatus`), `attemptCount` the attempts it had
 * then (this one's number), `nextAttemptAt` when the next is, for one that
 * will be retried, and `at` when the attempt was recorded. `url` is where
 * this attempt went.
 */
export const AttemptedDelivery = Schema.Struct({
  id: DeliveryId,
  requestId: RequestId,
  destination: Schema.String,
  url: Schema.String,
  status: DeliveryStatus,
  responseStatus: Schema.NullOr(Schema.Int),
  attemptCount: Schema.Int,
  nextAttemptAt: Schema.NullOr(Schema.DateTimeUtc),
  at: Schema.DateTimeUtc,
});
export type AttemptedDelivery = typeof AttemptedDelivery.Type;

/**
 * One line of `dh tail`, and with `--json` one object per line:
 *
 * - `Received`: a request arrived.
 * - `Retrying`: an attempt at a delivery failed and another is scheduled.
 *   The delivery is as the attempt left it (`AttemptedDelivery`): still
 *   pending, the attempt's outcome on it, and when the next is.
 * - `Settled`: an attempt gave a delivery its outcome, delivered or
 *   failed, as the attempt left it.
 * - `CheckedAgain`: a held request was checked again: `verified` or
 *   `released` and given `deliveries`, or still `held`, with the verdict
 *   it has now.
 * - `IssueOpened`, `IssueResolved`: an issue opened, or was resolved, as
 *   the change log's event says it (`IssueEvent`).
 * - `DeliveryCancelled`: a delivery was cancelled by hand, as the change
 *   log's event says it.
 */
export const TailEvent = Schema.Union([
  Schema.TaggedStruct("Received", { request: ReceivedRequestSummary }),
  Schema.TaggedStruct("CheckedAgain", {
    requestId: RequestId,
    occurredAt: Schema.DateTimeUtc,
    source: Schema.NullOr(Schema.String),
    outcome: CheckOutcome,
    verification: Schema.NullOr(Verification),
    deliveries: Schema.Int,
  }),
  Schema.TaggedStruct("Retrying", { delivery: AttemptedDelivery }),
  Schema.TaggedStruct("Settled", { delivery: AttemptedDelivery }),
  IssueOpened,
  IssueResolved,
  DeliveryCancelled,
]);
export type TailEvent = typeof TailEvent.Type;

/** Where tail is in the change log, across all its connections. */
export interface Cursor {
  /** The last row it was told of, or where its last `Watching` started. */
  readonly last: Option.Option<number>;
}

/** Before the first connection: nothing seen, so it starts from now. */
export const start: Cursor = { last: Option.none() };

/** What to ask for on connecting: from now, or after the last row seen. */
export const eventsFrom = (cursor: Cursor): string =>
  Option.match(cursor.last, {
    onNone: () => "now",
    onSome: (sequence) => String(sequence),
  });

/** What tail must read over the API to print a row. */
export type Show =
  | { readonly _tag: "Request"; readonly requestId: RequestId }
  | {
      /**
       * An attempt whose row was written before it carried where it went:
       * the delivery is read for that alone.
       */
      readonly _tag: "Attempt";
      readonly attempt: AttemptRecorded;
    };

/** Where an attempt went, which its row says unless it is from before. */
interface Where {
  readonly requestId: RequestId;
  readonly destination: string;
  readonly url: string;
}

/** The line an attempt prints, from its row and where it went. */
const fromRow = (row: AttemptRecorded, where: Where): TailEvent => {
  const delivery: AttemptedDelivery = {
    id: row.deliveryId,
    requestId: where.requestId,
    destination: where.destination,
    url: where.url,
    status: row.deliveryStatus,
    responseStatus: row.responseStatus,
    attemptCount: row.number,
    nextAttemptAt: row.nextAttemptAt ?? null,
    at: row.occurredAt,
  };
  return row.deliveryStatus === "pending"
    ? { _tag: "Retrying", delivery }
    : { _tag: "Settled", delivery };
};

/** What to do about a frame. */
export type Step =
  /** The stream starts: beat at this pace, and say so if rows were lost. */
  | {
      readonly _tag: "Watching";
      readonly heartbeatSeconds: number;
      readonly missed: boolean;
    }
  /** Print this, in the order of the rows: the row said all of it. */
  | { readonly _tag: "Print"; readonly event: TailEvent }
  /** Read this, then print it, in the order of the rows. */
  | { readonly _tag: "Show"; readonly show: Show }
  /** A row seen before, or one that prints nothing. */
  | { readonly _tag: "Skip" };

/**
 * What a row prints: the line itself, when the row carries all of it, or
 * what tail must read to print it, or nothing.
 */
export const toStep = (change: Change): Step =>
  Option.match(eventOf(change), {
    onNone: (): Step => ({ _tag: "Skip" }),
    onSome: (event): Step => {
      switch (event._tag) {
        case "RequestReceived":
          return Option.match(event.summary, {
            // Written before the event carried the whole summary.
            onNone: (): Step => ({
              _tag: "Show",
              show: { _tag: "Request", requestId: event.requestId },
            }),
            onSome: (request): Step => ({
              _tag: "Print",
              event: { _tag: "Received", request },
            }),
          });
        case "RequestCheckedAgain":
          return {
            _tag: "Print",
            event: {
              _tag: "CheckedAgain",
              requestId: event.requestId,
              occurredAt: event.occurredAt,
              source: event.source,
              outcome: event.outcome,
              verification: event.verification,
              deliveries: event.deliveries,
            },
          };
        case "AttemptRecorded": {
          const { requestId, destination, url } = event;
          return requestId !== undefined &&
            destination !== undefined &&
            url !== undefined
            ? {
                _tag: "Print",
                event: fromRow(event, { requestId, destination, url }),
              }
            : // Written before the event said where the attempt went.
              { _tag: "Show", show: { _tag: "Attempt", attempt: event } };
        }
        case "IssueOpened":
        case "IssueResolved":
        case "DeliveryCancelled":
          return { _tag: "Print", event };
        // A secret changed: nothing a line of tail shows.
        case "SecretSet":
        case "SecretRolled":
        case "SecretRemoved":
          return { _tag: "Skip" };
        default:
          return { _tag: "Skip" };
      }
    },
  });

export const onFrame = (
  cursor: Cursor,
  frame: WatchDown,
): readonly [Cursor, Step] => {
  switch (frame._tag) {
    case "Watching":
      // The stream resumes after `after`, whatever was asked: past the
      // replay bound it is the newest row, which may be below a sequence
      // asked for that the log never reached.
      return [
        { last: Option.some(frame.after) },
        {
          _tag: "Watching",
          heartbeatSeconds: frame.heartbeatSeconds,
          missed: frame.missed,
        },
      ];
    case "Change": {
      if (Option.isSome(cursor.last) && frame.sequence <= cursor.last.value) {
        return [cursor, { _tag: "Skip" }];
      }
      const next: Cursor = { last: Option.some(frame.sequence) };
      return [next, toStep(frame)];
    }
    case "ListenerChanged":
      // Who is listening is `dh listener`'s to say, not tail's.
      return [cursor, { _tag: "Skip" }];
  }
};

/**
 * A request as the line that says it arrived, read over the API for a row
 * that did not carry its summary. The same line as `Print` gives for a row
 * that did.
 */
export const received = (request: ReceivedRequest): TailEvent => ({
  _tag: "Received",
  request: request.summary,
});

/**
 * What an attempt from an older row prints: the attempt as its row says
 * it, with only what the row lacks (its destination, where it went, the
 * request on a row older still) taken from the delivery as it was read.
 * The delivery may have moved on since (another attempt, a replay), which
 * changes nothing of what this attempt did.
 */
export const attempted = (
  show: Extract<Show, { readonly _tag: "Attempt" }>,
  delivery: Pick<Delivery, "requestId" | "destination" | "url">,
): TailEvent =>
  fromRow(show.attempt, {
    requestId: show.attempt.requestId ?? delivery.requestId,
    destination: show.attempt.destination ?? delivery.destination,
    url: show.attempt.url ?? delivery.url,
  });

/** Why `dh tail` stops of its own accord. */
export type Stop = { readonly _tag: "Full" } | RelayRules.ProtocolStop;

export const after = (ending: RelayRules.Ending): RelayRules.Next<Stop> =>
  ending._tag === "Closed" && ending.code === CloseCode.full
    ? { _tag: "Stop", stop: { _tag: "Full" } }
    : RelayRules.afterClose(ending);

/** What `dh tail` says when it stops of its own accord. */
export const stopMessage = (stop: Stop): string => {
  switch (stop._tag) {
    case "Full":
      return `Stopped: this environment has the most watchers it allows (${watcherLimit}). Close another dh tail or dashboard tab, then run dh tail again.`;
    case "Outdated":
    case "Unreadable":
      return RelayRules.protocolStopMessage(stop, "tail");
  }
};

/** What tail says when rows it asked for will never be sent. */
export const missedMessage =
  "Missed some events while reconnecting. See them: dh requests list, dh deliveries list";

/** What tail says when more is happening than it can show as it happens. */
export const behindMessage =
  "Falling behind; dh tail skips ahead if it falls too far, and says so.";
