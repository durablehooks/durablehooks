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
 * says less than a line shows, so tail always reads the delivery. Every
 * attempt is recorded through one path, a sender's report and the sweep
 * giving up alike, so every way a delivery settles comes as an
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
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryCancelled } from "@durablehooks/delivery/domain/DeliveryEvent";
import {
  IssueOpened,
  IssueResolved,
} from "@durablehooks/delivery/domain/IssueEvent";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import {
  type ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Option, Schema } from "effect";
import * as RelayRules from "./RelayRules.ts";

/**
 * One line of `dh tail`, and with `--json` one object per line:
 *
 * - `Received`: a request arrived.
 * - `Retrying`: an attempt at a delivery failed and another is scheduled.
 *   The delivery is as it was then: still pending, its last attempt's
 *   outcome on it, `attemptCount` the attempts so far and `readyAt` when
 *   the next is.
 * - `Settled`: a delivery has its outcome, delivered or failed.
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
  Schema.TaggedStruct("Retrying", { delivery: Delivery }),
  Schema.TaggedStruct("Settled", { delivery: Delivery }),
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
      readonly _tag: "Attempt";
      readonly deliveryId: DeliveryId;
      /** The attempt's number: the delivery's `attemptCount` it left. */
      readonly number: number;
      /** Whether the attempt settled the delivery. */
      readonly settled: boolean;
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
        case "AttemptRecorded":
          return {
            _tag: "Show",
            show: {
              _tag: "Attempt",
              deliveryId: event.deliveryId,
              number: event.number,
              settled: event.deliveryStatus !== "pending",
            },
          };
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
 * What an attempt prints, from the delivery as it was read. Read after the
 * row was written, the delivery may have moved on (another attempt, a
 * replay): then it prints nothing, since the row that moved it on is in the
 * stream too, and says what it became.
 */
export const attempted = (
  show: Extract<Show, { readonly _tag: "Attempt" }>,
  delivery: Delivery,
): Option.Option<TailEvent> => {
  if (delivery.attemptCount !== show.number) {
    return Option.none();
  }
  if (show.settled) {
    return delivery.status === "pending"
      ? Option.none()
      : Option.some({ _tag: "Settled", delivery });
  }
  return delivery.status === "pending"
    ? Option.some({ _tag: "Retrying", delivery })
    : Option.none();
};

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
