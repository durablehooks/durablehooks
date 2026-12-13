/**
 * The relay's wire protocol (docs/relay.md, section 1): the socket `dh listen`
 * holds to an environment's object, through the API Worker. It is shared by
 * the three parties to it: the API Worker, which checks who is connecting
 * and passes the upgrade on; the object, which accepts it; and `dh`.
 *
 * A frame is one text message holding the JSON form of one member of `Down`
 * (object to machine) or `Up` (machine to object), the way values already
 * cross between a Worker and the object. The heartbeat is the two literal
 * texts `ping` and `pong`, which are not JSON: the runtime answers `ping`
 * for the object, without waking it, only when the message matches exactly.
 *
 * Every frame is defined here, so the file is the whole protocol: `Connect`,
 * `Welcome`, `Superseded`, the heartbeat and the close codes hold the socket
 * up; `Waiting`, `Take`, `Job`, `Nothing`, `Outcome`, `Settled` and
 * `Forgotten` carry deliveries on it. What the frames carry is the delivery
 * context's: who a listener is (`ListenerId`, `MachineName`) and the rules
 * for its sockets (`Listener.ts`), of which this only names the timings a
 * machine is told.
 *
 * **Watchers.** The same endpoint takes a second kind of socket, one that
 * is only told what happens in the environment: `dh tail` and the
 * dashboard (docs/relay.md, section 1, "Watchers"). It connects with
 * `Watch` in place of `Connect`, is welcomed with `Watching`, and is then
 * sent one `Change` per row of the environment's change log, first the
 * rows after the sequence it asked for and then each row as it is written.
 * It sends nothing but `ping`. Its frames are a union of their own,
 * `WatchDown`, so nothing a listener decodes changes: a listener is never
 * sent one, and a watcher is never sent a listener's.
 *
 * A watcher is also told when who is listening changes (`ListenerChanged`):
 * a listener let in, replacing or taking over from another, or closed. It
 * is not a row of the log and has no sequence, and it names nobody: it is
 * a nudge to read presence again, as the dashboard reads it anyway. A
 * client built before it existed cannot decode it, and skips it, as both
 * of ours skip any frame they cannot read.
 *
 * A `Change` carries its event as the JSON the log stored, not as a member
 * of a closed union: the log holds rows written by older code, and a
 * watcher built today must be able to skip a kind added tomorrow. `eventOf`
 * reads one as an event of the delivery, routing or signatures context (an
 * issue's among the delivery context's), or says it is not one this build
 * knows: so a client from before issues skips `IssueOpened`.
 */
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import {
  AttemptOutcome,
  DurationMillis,
} from "@durablehooks/delivery/domain/Attempt";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryEvent } from "@durablehooks/delivery/domain/DeliveryEvent";
import { IssueEvent } from "@durablehooks/delivery/domain/IssueEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { MachineName } from "@durablehooks/delivery/domain/MachineName";
import { RoutingEvent } from "@durablehooks/routing/domain/RoutingEvent";
import { SecretEvent } from "@durablehooks/signatures/domain/SecretEvent";
import { Option, Schema, SchemaTransformation } from "effect";

/** The version of this protocol, as `Connect` carries it. */
export const protocolVersion = "1";

/** The query of the upgrade request. */
export const Connect = Schema.Struct({
  protocol: Schema.Literal(protocolVersion),
  /** Made once by a `dh listen` process, kept across its reconnects. */
  listener: ListenerId,
  machine: MachineName,
});
export type Connect = typeof Connect.Type;

// From the object to the machine.

/** The first frame on every socket. */
export class Welcome extends Schema.TaggedClass<Welcome>()("Welcome", {
  /** How often to send `ping`. */
  heartbeatSeconds: Schema.Int,
  /** The socket is closed at this age. Connect again before then. */
  reconnectWithinSeconds: Schema.Int,
}) {}

/** There may be a delivery to take. A nudge: it names none. */
export class Waiting extends Schema.TaggedClass<Waiting>()("Waiting", {}) {}

/** The answer to `Take` when there is a delivery: the request to make. */
export class Job extends Schema.TaggedClass<Job>()("Job", {
  job: DispatchJob,
}) {}

/** The answer to `Take` when there is none. */
export class Nothing extends Schema.TaggedClass<Nothing>()("Nothing", {}) {}

/** Acknowledges an Outcome, including duplicates and superseded claims. */
export class Settled extends Schema.TaggedClass<Settled>()("Settled", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
  status: DeliveryStatus,
  ignored: Schema.optionalKey(Schema.Literal(true)),
}) {}

/**
 * A terminal answer for a missing delivery or a superseded report whose
 * current status cannot be disclosed. Only the submitted IDs are echoed.
 */
export class Forgotten extends Schema.TaggedClass<Forgotten>()("Forgotten", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
}) {}

/** Another machine is the listener now. The socket closes after this. */
export class Superseded extends Schema.TaggedClass<Superseded>()("Superseded", {
  machine: MachineName,
}) {}

export const Down = Schema.Union([
  Welcome,
  Waiting,
  Job,
  Nothing,
  Settled,
  Forgotten,
  Superseded,
]);
export type Down = typeof Down.Type;

// From the machine to the object.

/** Give me the oldest delivery that is waiting for a machine. */
export class Take extends Schema.TaggedClass<Take>()("Take", {
  /** A listener that echoes the job claim and correlates acknowledgements by it. */
  claims: Schema.optional(Schema.Literal(true)),
}) {}

/**
 * What came of sending a job. No `startedAt`: the object stamps the attempt
 * when this arrives, less the duration, since a laptop's clock is not
 * trusted to order attempts.
 */
export class Outcome extends Schema.TaggedClass<Outcome>()("Outcome", {
  deliveryId: DeliveryId,
  claimId: Schema.optional(ClaimId),
  /**
   * An attempt never takes less than no time, but a `dh` that timed one on
   * a wall clock that stepped back could say it did. Such a frame is read
   * as taking none, rather than refused: refused, the machine would keep
   * the outcome and send it again for ever.
   */
  durationMillis: Schema.Int.pipe(
    Schema.decodeTo(
      DurationMillis,
      SchemaTransformation.transform({
        decode: (millis) => Math.max(0, millis),
        encode: (millis) => millis,
      }),
    ),
  ),
  outcome: AttemptOutcome,
}) {}

export const Up = Schema.Union([Take, Outcome]);
export type Up = typeof Up.Type;

/** A frame from the object, as the text message that carries it. */
export const DownFrame = Schema.fromJsonString(Schema.toCodecJson(Down));
/** A frame from the machine, as the text message that carries it. */
export const UpFrame = Schema.fromJsonString(Schema.toCodecJson(Up));

/** The heartbeat, answered by the runtime for the object. */
export const ping = "ping";
export const pong = "pong";

/** The close codes the relay gives a meaning to. */
export const CloseCode = {
  /** Another listener took over, after `Superseded`. Stop. */
  superseded: 4001,
  /** The protocol version is not spoken. Stop, and update `dh`. */
  unsupported: 4002,
  /** The socket reached its age. Connect again at once. */
  aged: 4003,
  /** A newer socket of the same listener replaced this one. */
  replaced: 4004,
  /**
   * A frame from the machine was not one of this protocol's: the two sides
   * disagree about it, so the socket is closed with WebSocket's own code
   * for data that is not what was agreed, and the reason says which.
   */
  unreadable: 1007,
  /**
   * The environment already has as many watchers as it allows
   * (`watcherLimit`). Sent to the newcomer, whose socket is opened only to
   * be closed with it, since a refused upgrade cannot be told apart from
   * no server. The watchers already there are left alone; what the
   * newcomer does next is its own (`dh tail` stops and says so, the
   * dashboard goes back to asking).
   */
  full: 4005,
  /**
   * WebSocket's code for a server that could not do what was asked. A
   * watcher is closed with it when it could not be sent the rows it is
   * owed (the log could not be read, or the send failed), so it connects
   * again and asks from the last row it was told, instead of waiting,
   * unaware, for a later change to bring them. A client that does not know
   * it connects again, backing off, as after any drop.
   */
  failed: 1011,
  /**
   * WebSocket's general code for a broken rule. The object does not send
   * it today, but a runtime or proxy between the two may, and `dh` reads it
   * as `unreadable`: this side broke a rule of the other's, and sending
   * the same again would break it again.
   */
  violation: 1008,
} as const;

/** How often the machine sends `ping`. */
export const heartbeatSeconds = 30;
/** How long the machine waits for `pong` before dropping the socket. */
export const pongWithinSeconds = 10;

// Watchers.

/**
 * A row's place in the environment's change log: counts up from 1, one per
 * row, never reused. 0 is "before the first row".
 */
export const Sequence = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Where a watcher's stream starts: `now`, for nothing written before it
 * connected, or after the row with this sequence, as the text of a query.
 */
export const EventsFrom = Schema.Union([
  Schema.Literal("now"),
  // Digits only, short of where numbers stop being exact: `NumberFromString`
  // alone would take "", " 3" and "0x10".
  Schema.String.check(Schema.isPattern(/^(0|[1-9][0-9]{0,14})$/)).pipe(
    Schema.decodeTo(
      Sequence,
      SchemaTransformation.transform({
        decode: (digits) => Number(digits),
        encode: (sequence) => String(sequence),
      }),
    ),
  ),
]);
export type EventsFrom = typeof EventsFrom.Type;

/**
 * The query of a watcher's upgrade request. A query with `events` is a
 * watcher's, whatever else it carries; one without it is a listener's
 * (`Connect`).
 */
export const Watch = Schema.Struct({
  protocol: Schema.Literal(protocolVersion),
  events: EventsFrom,
});
export type Watch = typeof Watch.Type;

/**
 * The most rows a watcher is sent to catch up when it connects. A watcher
 * that asks for more history than this (it was away a long while, or asks
 * from 0 in a busy environment) is not sent any of it: `Watching` says it
 * `missed` rows, and it reads what it shows again, over the API.
 */
export const replayLimit = 500;

/**
 * The most watchers an environment holds open at once. One more is
 * refused with `CloseCode.full`. A watcher costs the object a frame per
 * row, written while it answers the call that wrote the row.
 */
export const watcherLimit = 32;

/**
 * The first frame on a watcher's socket: the heartbeat and lifetime, as
 * `Welcome` says them, and where the stream of `Change` frames starts.
 */
export class Watching extends Schema.TaggedClass<Watching>()("Watching", {
  /** How often to send `ping`. */
  heartbeatSeconds: Schema.Int,
  /** The socket is closed at this age (4003). Connect again before then. */
  reconnectWithinSeconds: Schema.Int,
  /**
   * The stream starts after this row: the next `Change` has a higher
   * sequence. With `events=now`, the newest row when it connected. With
   * `events=<n>` and `missed` false, `n`, and the rows after it come next.
   */
  after: Sequence,
  /**
   * True when rows the watcher asked for will never be sent: more were
   * written since its sequence than `replayLimit`, or it asked from a
   * sequence the log has not reached (another environment's, say). The
   * stream resumes after
   * `after`; anything built from earlier frames is stale, so read the
   * environment again over the API before showing the stream.
   */
  missed: Schema.Boolean,
}) {}

/**
 * One row of the environment's change log, as written. A watcher keeps the
 * sequence of the last it was sent, connects again with
 * `events=<sequence>`, and skips any row whose sequence is not above it.
 */
export class Change extends Schema.TaggedClass<Change>()("Change", {
  sequence: Sequence,
  occurredAt: Schema.DateTimeUtc,
  /** The event's tag, such as `RequestReceived`. May be one unknown here. */
  kind: Schema.String,
  /** The identifier of what the event is about: a request, a delivery, or `routing`. */
  subjectId: Schema.String,
  /** The event's JSON form, as its Schema encoded it when it was written. */
  payload: Schema.Json,
}) {}

/**
 * Who is listening to the environment changed: a listener's socket was let
 * in (a new machine, one taking over, or the same `dh listen` replacing
 * its socket) or closed. Read presence again
 * (`GET /v1/environments/<id>/presence`) to learn who it is now.
 *
 * A nudge, not the presence itself: presence names the principal and the
 * machine, which the API serves to whoever may read the environment, and
 * a client reads it there, with the rest of what it shows, rather than
 * from a second copy here that would have to be kept in step with the
 * API's. It is not a row of the change log, so it has no sequence and is
 * never replayed: a watcher that connects reads presence once, as it
 * reads everything else. A machine that goes silent without closing is
 * never announced: presence says it is offline once it has not been heard
 * from for `Listener.onlineWithinSeconds`, and only when it is next read.
 */
export class ListenerChanged extends Schema.TaggedClass<ListenerChanged>()(
  "ListenerChanged",
  {},
) {}

export const WatchDown = Schema.Union([Watching, Change, ListenerChanged]);
export type WatchDown = typeof WatchDown.Type;

/** A frame to a watcher, as the text message that carries it. */
export const WatchFrame = Schema.fromJsonString(Schema.toCodecJson(WatchDown));

/**
 * An event a change can carry that this build knows. A secret's events
 * name it by its last four, never the secret (`SecretEvent`); an issue's
 * carry its identifiers, destination, kind and counts (`IssueEvent`).
 */
export type KnownEvent =
  DeliveryEvent | IssueEvent | RoutingEvent | SecretEvent;

const decodeKnown = Schema.decodeUnknownOption(
  Schema.toCodecJson(
    Schema.Union([
      ...DeliveryEvent.members,
      ...IssueEvent.members,
      ...RoutingEvent.members,
      ...SecretEvent.members,
    ]),
  ),
);

/**
 * The event a change carries, if it is one this build knows: a kind added
 * since, or a payload that no longer reads as its kind, is `None`, to be
 * skipped rather than failed on.
 */
export const eventOf = (change: Change): Option.Option<KnownEvent> =>
  Option.filter(
    decodeKnown(change.payload),
    (event) => event._tag === change.kind,
  );
