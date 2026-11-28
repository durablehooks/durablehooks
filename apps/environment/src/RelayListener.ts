/**
 * The rules that decide which of an environment's sockets is its listener,
 * whether that listener is online, and what happens to the others
 * (docs/relay.md, sections 4 and 5). They are pure, so they are tested in a
 * table; `RelaySockets.ts` reads the runtime and applies what they decide.
 *
 * Nothing here is kept between calls. Everything a decision needs is read
 * from the runtime each time (the socket's tag, its attachment, its
 * `readyState`, when it last pinged), because the object may have been
 * evicted and woken since the socket was accepted.
 *
 * - **The listener** is the newest socket that is open, readable, and not
 *   yet an hour old. A socket the object has closed, or one whose machine
 *   has gone silent, can still be listed by the runtime; closed ones are
 *   never the listener, and silent ones are the listener but not online.
 * - **Every other open socket is retired**: one that reached its age, or
 *   whose attachment cannot be read, is closed with 4003 so its machine
 *   connects again (and is checked again); an older socket beside the
 *   listener is displaced as an arrival would displace it.
 */
import { ListenerId } from "@durablehooks/api/ListenerId";
import {
  Listening,
  MachineName,
  onlineWithinSeconds,
  socketLifetimeSeconds,
} from "@durablehooks/api/Relay";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import {
  Array as Arr,
  DateTime,
  Duration,
  Option,
  Order,
  Schema,
} from "effect";

/** The tag every listener socket carries. */
export const listenerTag = "listener";

/** What a listener's socket carries across eviction, set when it is accepted. */
export const ListenerAttachment = Schema.Struct({
  listener: ListenerId,
  machine: MachineName,
  /** Set by the API Worker in a header of its own; never by the machine. */
  principal: Principal,
  connectedAt: Schema.DateTimeUtc,
});
export type ListenerAttachment = typeof ListenerAttachment.Type;

/** The attachment as it is stored: plain data the runtime can clone. */
export const ListenerAttachmentWire = Schema.toCodecJson(ListenerAttachment);

/** One socket tagged `listener`, as the runtime reports it now. */
export interface Candidate<Socket> {
  readonly socket: Socket;
  /** `readyState` is OPEN. */
  readonly open: boolean;
  /** `None` when the attachment is missing or does not decode. */
  readonly attachment: Option.Option<ListenerAttachment>;
  /** When the runtime last answered its `ping`. */
  readonly lastPing: Option.Option<DateTime.Utc>;
}

/** The listener, with what was read about it. */
export interface Current<Socket> extends Candidate<Socket> {
  readonly attachment: Option.Some<ListenerAttachment>;
}

/** How a socket that is not, or is no longer, the listener is closed. */
export type Retirement =
  /** Reached its age, or unreadable: close 4003, connect again at once. */
  | { readonly _tag: "Aged" }
  /** The same listener has a newer socket: close 4004. */
  | { readonly _tag: "Replaced" }
  /** Another listener took over: send `Superseded`, close 4001. */
  | { readonly _tag: "Superseded"; readonly by: MachineName };

export interface Selection<Socket> {
  readonly listener: Option.Option<Current<Socket>>;
  readonly retire: ReadonlyArray<{
    readonly socket: Socket;
    readonly as: Retirement;
  }>;
}

const lifetime = Duration.seconds(socketLifetimeSeconds);
const onlineWithin = Duration.seconds(onlineWithinSeconds);

/** Whether a socket connected at `connectedAt` is too old to use at `now`. */
export const isAged = (connectedAt: DateTime.Utc, now: DateTime.Utc): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(connectedAt) >=
  Duration.toMillis(lifetime);

/** What happens to the listener when a socket of `newcomer` arrives. */
export const displaced = (
  current: ListenerAttachment,
  newcomer: { readonly listener: ListenerId; readonly machine: MachineName },
): Retirement =>
  current.listener === newcomer.listener
    ? { _tag: "Replaced" }
    : { _tag: "Superseded", by: newcomer.machine };

/** What happens to the current listener, if any, when `newcomer` arrives. */
export const arrival = <Socket>(
  current: Option.Option<Current<Socket>>,
  newcomer: { readonly listener: ListenerId; readonly machine: MachineName },
): Option.Option<{ readonly socket: Socket; readonly as: Retirement }> =>
  Option.map(current, (listener) => ({
    socket: listener.socket,
    as: displaced(listener.attachment.value, newcomer),
  }));

const byConnectedAt = Order.mapInput(
  DateTime.Order,
  (candidate: Current<unknown>) => candidate.attachment.value.connectedAt,
);

const isReadable = <Socket>(
  candidate: Candidate<Socket>,
): candidate is Current<Socket> => Option.isSome(candidate.attachment);

/** Which socket is the listener, and which open sockets to close. */
export const select = <Socket>(
  candidates: ReadonlyArray<Candidate<Socket>>,
  now: DateTime.Utc,
): Selection<Socket> => {
  const open = candidates.filter((candidate) => candidate.open);
  const isUsable = (
    candidate: Candidate<Socket>,
  ): candidate is Current<Socket> =>
    isReadable(candidate) &&
    !isAged(candidate.attachment.value.connectedAt, now);
  const [newest, ...older] = Arr.sort(
    open.filter(isUsable),
    Order.flip(byConnectedAt),
  );
  const unusable = open.filter((candidate) => !isUsable(candidate));
  return {
    listener: Option.fromUndefinedOr(newest),
    retire: [
      ...unusable.map((candidate) => ({
        socket: candidate.socket,
        as: { _tag: "Aged" } as const,
      })),
      ...(newest === undefined
        ? []
        : older.map((candidate) => ({
            socket: candidate.socket,
            as: displaced(candidate.attachment.value, newest.attachment.value),
          }))),
    ],
  };
};

/** When a listener was last heard from: the later of connecting and pinging. */
export const heardAt = (listener: Current<unknown>): DateTime.Utc =>
  Option.match(listener.lastPing, {
    onNone: () => listener.attachment.value.connectedAt,
    onSome: (ping) => DateTime.max(ping, listener.attachment.value.connectedAt),
  });

/** Whether a listener heard from at `heard` counts as online at `now`. */
export const isOnline = (heard: DateTime.Utc, now: DateTime.Utc): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(heard) <
  Duration.toMillis(onlineWithin);

/** The listener as presence reports it. */
export const listening = (
  listener: Current<unknown>,
  now: DateTime.Utc,
): Listening => {
  const heard = heardAt(listener);
  const {
    listener: id,
    machine,
    principal,
    connectedAt,
  } = listener.attachment.value;
  return new Listening({
    listener: id,
    machine,
    principal,
    connectedAt,
    heardAt: heard,
    online: isOnline(heard, now),
  });
};
