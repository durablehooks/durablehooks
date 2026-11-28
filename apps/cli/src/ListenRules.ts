/**
 * What `dh listen` does on each frame and each close of its socket, and how
 * long it waits before connecting again (docs/relay.md, section 1). It is
 * pure, so every case is tested in a table; `Listen.ts` holds the socket and
 * does what these rules say.
 *
 * - A close it did not ask for is followed by a new connection: at once
 *   after 4003 (the socket reached its age), otherwise after a wait that
 *   starts at 1 second and doubles to 30, jittered, and starts over once a
 *   connection has been welcomed.
 * - It stops on 4001 or after `Superseded` (another machine took over), on
 *   4002 (this `dh` is too old), on 4004 read on the socket it is using
 *   (another process has its listener identifier), and on 1007 or 1008 (the
 *   object could not read a frame this `dh` sent, so it is out of step with
 *   the protocol). Restarting would take the environment back and forth for
 *   ever, or send the same unreadable frame again.
 * - Before each connection the API is asked first (`Listen.ts`). A failure
 *   that may pass, such as a 503 or nothing answering, is waited out on the
 *   same backoff as a dropped socket (`isPassing`); any other stops it.
 *
 * Deliveries over the socket are kept in `Hands`, which outlives every
 * connection: `onFrame` hands their frames (`Waiting`, `Job`, `Nothing`,
 * `Settled`, `Forgotten`) on as `Deliveries`, and `onDelivery` says what to
 * send, run and print for each, and for each request that finishes:
 *
 * - On `Welcome`: send again every `Outcome` never answered, then ask. On
 *   `Waiting`: ask. On `Settled` or `Forgotten`: forget that outcome, and
 *   ask again. On `Nothing`: stop asking until told `Waiting`.
 * - To ask is to send `Take` until six deliveries are in hand (takes not
 *   yet answered, and requests running), the dispatcher's limit.
 * - A `Job` is run. When its request finishes, its `Outcome` is kept until
 *   it is answered, and sent at once if a connection is up, else on the
 *   next one. A request belongs to the command, not the connection.
 */
import {
  CloseCode,
  type Down,
  type Forgotten,
  type Job,
  type Nothing,
  type Outcome,
  type Settled,
  Take,
  type Up,
  type Waiting,
} from "@durablehooks/api/Relay";
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import type { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Option, Predicate } from "effect";

/** What one connection has learnt so far. */
export interface Connection {
  /** `Welcome` arrived: the object accepted this machine as its listener. */
  readonly welcomed: boolean;
  /** The machine named by a `Superseded` frame, if one came. */
  readonly supersededBy: Option.Option<string>;
}

export const fresh: Connection = {
  welcomed: false,
  supersededBy: Option.none(),
};

/** What to do about a frame from the object. */
export type Step =
  /** Start the heartbeat at this pace, and start taking deliveries. */
  | { readonly _tag: "Welcomed"; readonly heartbeatSeconds: number }
  /** Another machine is the listener; the close that follows stops `dh`. */
  | { readonly _tag: "Superseded"; readonly machine: string }
  /** A frame about deliveries, for `onDelivery`. */
  | { readonly _tag: "Deliveries"; readonly frame: DeliveryFrame };

/** The frames about deliveries. */
export type DeliveryFrame = Waiting | Job | Nothing | Settled | Forgotten;

export const onFrame = (
  connection: Connection,
  frame: Down,
): readonly [Connection, Step] => {
  switch (frame._tag) {
    case "Welcome":
      return [
        { ...connection, welcomed: true },
        { _tag: "Welcomed", heartbeatSeconds: frame.heartbeatSeconds },
      ];
    case "Superseded":
      return [
        { ...connection, supersededBy: Option.some(frame.machine) },
        { _tag: "Superseded", machine: frame.machine },
      ];
    case "Waiting":
    case "Job":
    case "Nothing":
    case "Settled":
    case "Forgotten":
      return [connection, { _tag: "Deliveries", frame }];
  }
};

/** How a connection ended. */
export type Ending =
  /** The socket was closed, with this code. */
  | { readonly _tag: "Closed"; readonly code: number; readonly reason: string }
  /** No `pong` came in time: the connection is dead, and was dropped. */
  | { readonly _tag: "Silent" }
  /** It never opened, or the API could not be asked first. */
  | { readonly _tag: "NotOpened"; readonly why: string };

/** Why `dh listen` stops of its own accord. */
export type Stop =
  | { readonly _tag: "Superseded"; readonly machine: Option.Option<string> }
  | { readonly _tag: "Outdated" }
  | { readonly _tag: "Duplicate" }
  /** The object could not read a frame this `dh` sent. */
  | { readonly _tag: "Unreadable"; readonly code: number };

export type Next =
  | { readonly _tag: "Stop"; readonly stop: Stop }
  | { readonly _tag: "Reconnect"; readonly at: "once" | "backoff" };

/**
 * The standard closes for a frame that could not be read (RFC 6455: 1007,
 * data not as the protocol says; 1008, a policy broken). The object gives
 * the first to a socket that sends what `Up` does not decode.
 */
const unreadable: ReadonlySet<number> = new Set([
  CloseCode.unreadable,
  CloseCode.violation,
]);

export const after = (connection: Connection, ending: Ending): Next => {
  if (
    Option.isSome(connection.supersededBy) ||
    (ending._tag === "Closed" && ending.code === CloseCode.superseded)
  ) {
    return {
      _tag: "Stop",
      stop: { _tag: "Superseded", machine: connection.supersededBy },
    };
  }
  if (ending._tag !== "Closed") {
    return { _tag: "Reconnect", at: "backoff" };
  }
  if (unreadable.has(ending.code)) {
    return { _tag: "Stop", stop: { _tag: "Unreadable", code: ending.code } };
  }
  switch (ending.code) {
    case CloseCode.unsupported:
      return { _tag: "Stop", stop: { _tag: "Outdated" } };
    case CloseCode.replaced:
      return { _tag: "Stop", stop: { _tag: "Duplicate" } };
    case CloseCode.aged:
      return { _tag: "Reconnect", at: "once" };
    default:
      return { _tag: "Reconnect", at: "backoff" };
  }
};

/** What `dh listen` says when it stops of its own accord. */
export const stopMessage = (stop: Stop): string => {
  switch (stop._tag) {
    case "Superseded":
      return `${Option.getOrElse(stop.machine, () => "Another machine")} is listening to this environment now, so this one has stopped.`;
    case "Outdated":
      return "This environment speaks a newer relay protocol than this dh. Update dh, then run `dh listen` again.";
    case "Duplicate":
      return "Another dh listen is using this one's identifier, so this one has stopped.";
    case "Unreadable":
      return `The environment could not read what this dh sent (closed with ${stop.code}), so it has stopped. Update dh, then run \`dh listen\` again.`;
  }
};

/**
 * How many connections in a row have failed, once one has ended: the count
 * starts over when that one was welcomed, so the next wait is the shortest.
 */
export const failuresAfter = (
  failures: number,
  connection: Connection,
): number => (connection.welcomed ? 0 : failures);

/**
 * Whether a failure of the check made before a connection may pass if it is
 * asked again later: the API answered 503, or nothing answered. Any other
 * failure (a refused credential, an environment that is not the caller's)
 * is the command's, and stops it.
 */
export const isPassing = (error: unknown): boolean =>
  Predicate.isTagged(error, "ServiceUnavailable") ||
  (Predicate.isTagged(error, "HttpClientError") &&
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "TransportError"));

export const backoffBaseMillis = 1_000;
export const backoffMaxMillis = 30_000;

/**
 * How long to wait before the connection after `failures` consecutive
 * failed ones (0 for the first wait). `jitter` is uniform in [0, 1); it
 * spreads the wait over 80% to 120% of the doubling, never above the cap.
 */
export const backoffMillis = (failures: number, jitter: number): number => {
  const doubled = backoffBaseMillis * 2 ** Math.min(failures, 16);
  const jittered = Math.round(doubled * (0.8 + 0.4 * jitter));
  return Math.min(backoffMaxMillis, jittered);
};

/** The most deliveries in hand at once, as the dispatcher's limit. */
export const maxInHand = 6;

/** An outcome reported, or to be, with where its request went. */
export interface Report {
  readonly outcome: Outcome;
  readonly url: string;
}

/** What `dh listen` holds of deliveries, across its connections. */
export interface Hands {
  /** A connection is up and welcomed: frames can be sent. */
  readonly connected: boolean;
  /** `Take`s sent on this connection and not yet answered. */
  readonly asking: number;
  /** Requests being made to the app. */
  readonly running: number;
  /** Told `Nothing`: no `Take` until `Waiting` or a new connection. */
  readonly idle: boolean;
  /** Outcomes not yet answered, by delivery, in the order reported. */
  readonly unanswered: ReadonlyMap<DeliveryId, Report>;
}

export const empty: Hands = {
  connected: false,
  asking: 0,
  running: 0,
  idle: false,
  unanswered: new Map(),
};

/** Something that happened to the deliveries in hand. */
export type DeliveryEvent =
  /** A connection was welcomed. */
  | { readonly _tag: "Connected" }
  /** The connection ended: unanswered `Take`s went with it. */
  | { readonly _tag: "Disconnected" }
  | { readonly _tag: "Frame"; readonly frame: DeliveryFrame }
  /** A request to the app finished. */
  | { readonly _tag: "Finished"; readonly report: Report };

/** What to do about it, in order. */
export type Action =
  | { readonly _tag: "Send"; readonly frame: Up }
  /** Make this request, then say `Finished`. */
  | { readonly _tag: "Run"; readonly job: DispatchJob }
  /** The environment recorded this outcome: say so on stdout. */
  | {
      readonly _tag: "Settled";
      readonly report: Report;
      readonly status: DeliveryStatus;
    }
  /** The environment does not have this delivery: say so on stderr. */
  | { readonly _tag: "Forgotten"; readonly deliveryId: DeliveryId };

/** `Take` until the hands are full, unless idle or not connected. */
const ask = (hands: Hands): readonly [Hands, ReadonlyArray<Action>] => {
  if (!hands.connected || hands.idle) {
    return [hands, []];
  }
  const room = Math.max(0, maxInHand - hands.asking - hands.running);
  return [
    { ...hands, asking: hands.asking + room },
    Array.from({ length: room }, () => ({
      _tag: "Send" as const,
      frame: new Take({}),
    })),
  ];
};

const without = (
  unanswered: ReadonlyMap<DeliveryId, Report>,
  deliveryId: DeliveryId,
): ReadonlyMap<DeliveryId, Report> => {
  const rest = new Map(unanswered);
  rest.delete(deliveryId);
  return rest;
};

export const onDelivery = (
  hands: Hands,
  event: DeliveryEvent,
): readonly [Hands, ReadonlyArray<Action>] => {
  switch (event._tag) {
    case "Connected": {
      const resent: ReadonlyArray<Action> = [...hands.unanswered.values()].map(
        (report) => ({ _tag: "Send", frame: report.outcome }),
      );
      const [next, takes] = ask({
        ...hands,
        connected: true,
        asking: 0,
        idle: false,
      });
      return [next, [...resent, ...takes]];
    }
    case "Disconnected":
      return [{ ...hands, connected: false, asking: 0 }, []];
    case "Finished": {
      const next: Hands = {
        ...hands,
        running: Math.max(0, hands.running - 1),
        unanswered: new Map(hands.unanswered).set(
          event.report.outcome.deliveryId,
          event.report,
        ),
      };
      return [
        next,
        hands.connected ? [{ _tag: "Send", frame: event.report.outcome }] : [],
      ];
    }
    case "Frame":
      return onDeliveryFrame(hands, event.frame);
  }
};

const onDeliveryFrame = (
  hands: Hands,
  frame: DeliveryFrame,
): readonly [Hands, ReadonlyArray<Action>] => {
  const answered = Math.max(0, hands.asking - 1);
  switch (frame._tag) {
    case "Waiting":
      return ask({ ...hands, idle: false });
    case "Nothing":
      return [{ ...hands, asking: answered, idle: true }, []];
    case "Job":
      return [
        { ...hands, asking: answered, running: hands.running + 1 },
        [{ _tag: "Run", job: frame.job }],
      ];
    case "Settled":
    case "Forgotten": {
      const report = hands.unanswered.get(frame.deliveryId);
      const [next, takes] = ask({
        ...hands,
        unanswered: without(hands.unanswered, frame.deliveryId),
      });
      // An answer to an outcome sent twice comes twice; it is said once.
      const said: ReadonlyArray<Action> =
        report === undefined
          ? []
          : frame._tag === "Settled"
            ? [{ _tag: "Settled", report, status: frame.status }]
            : [{ _tag: "Forgotten", deliveryId: frame.deliveryId }];
      return [next, [...said, ...takes]];
    }
  }
};
