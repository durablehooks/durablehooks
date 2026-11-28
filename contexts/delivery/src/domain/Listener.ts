/**
 * The rules for the machine an environment's deliveries `via: "listen"` go
 * to (docs/relay.md, sections 4 and 5): which of its sockets is the
 * listener, whether that listener is online, and what happens to the
 * others. They are pure, so they are tested in a table; the environment
 * object reads its sockets from the runtime and applies what they decide.
 *
 * They are generic over the socket, which only the runtime knows, and over
 * what a socket carries beyond `Connection`: the object keeps the principal
 * that connected beside it, which is tenancy's to define, not this
 * context's.
 *
 * Nothing here is kept between calls. Everything a decision needs is read
 * from the runtime each time, because the object may have been evicted and
 * woken since the socket was accepted.
 *
 * - **The listener** is the newest socket that is open, readable, and not
 *   yet an hour old. A socket that is closing, or whose machine has gone
 *   silent, can still be listed by the runtime; closing ones are never the
 *   listener, and silent ones are the listener but not online.
 * - **Every other open socket is retired**: one that reached its age, or
 *   that cannot be read, is `Aged`, so its machine connects again (and is
 *   checked again); an older socket beside the listener is displaced as an
 *   arrival would displace it.
 */
import {
  Array as Arr,
  DateTime,
  Duration,
  Option,
  Order,
  Schema,
} from "effect";
import { ListenerId } from "./ListenerId.ts";
import { MachineName } from "./MachineName.ts";

/**
 * No socket lives longer, so the access its credential was given is
 * checked again within the hour.
 */
export const socketLifetimeSeconds = 60 * 60;

/** Heard from within this long counts as online: two heartbeats and some slack. */
export const onlineWithinSeconds = 75;

/** Who a socket is, as it said when it connected. */
export const Connection = Schema.Struct({
  listener: ListenerId,
  machine: MachineName,
  connectedAt: Schema.DateTimeUtc,
});
export type Connection = typeof Connection.Type;

/** One of an environment's listener sockets, as the runtime reports it now. */
export interface Candidate<Socket, C extends Connection = Connection> {
  readonly socket: Socket;
  /** The socket is open, not closing or closed. */
  readonly open: boolean;
  /** `None` when what the socket carries is missing or does not decode. */
  readonly connection: Option.Option<C>;
  /** When the runtime last answered its `ping`. */
  readonly lastPing: Option.Option<DateTime.Utc>;
}

/** The listener, with what was read about it. */
export interface Current<
  Socket,
  C extends Connection = Connection,
> extends Candidate<Socket, C> {
  readonly connection: Option.Some<C>;
}

/** How a socket that is not, or is no longer, the listener is closed. */
export type Retirement =
  /** Reached its age, or unreadable: its machine connects again at once. */
  | { readonly _tag: "Aged" }
  /** The same listener has a newer socket. */
  | { readonly _tag: "Replaced" }
  /** Another listener took over, on this machine. */
  | { readonly _tag: "Superseded"; readonly by: MachineName };

export interface Selection<Socket, C extends Connection = Connection> {
  readonly listener: Option.Option<Current<Socket, C>>;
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
  current: Connection,
  newcomer: { readonly listener: ListenerId; readonly machine: MachineName },
): Retirement =>
  current.listener === newcomer.listener
    ? { _tag: "Replaced" }
    : { _tag: "Superseded", by: newcomer.machine };

/** What happens to the current listener, if any, when `newcomer` arrives. */
export const arrival = <Socket, C extends Connection>(
  current: Option.Option<Current<Socket, C>>,
  newcomer: { readonly listener: ListenerId; readonly machine: MachineName },
): Option.Option<{ readonly socket: Socket; readonly as: Retirement }> =>
  Option.map(current, (listener) => ({
    socket: listener.socket,
    as: displaced(listener.connection.value, newcomer),
  }));

const byConnectedAt = Order.mapInput(
  DateTime.Order,
  (candidate: Current<unknown>) => candidate.connection.value.connectedAt,
);

const isReadable = <Socket, C extends Connection>(
  candidate: Candidate<Socket, C>,
): candidate is Current<Socket, C> => Option.isSome(candidate.connection);

/** Which socket is the listener, and which open sockets to close. */
export const select = <Socket, C extends Connection>(
  candidates: ReadonlyArray<Candidate<Socket, C>>,
  now: DateTime.Utc,
): Selection<Socket, C> => {
  const open = candidates.filter((candidate) => candidate.open);
  const isUsable = (
    candidate: Candidate<Socket, C>,
  ): candidate is Current<Socket, C> =>
    isReadable(candidate) &&
    !isAged(candidate.connection.value.connectedAt, now);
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
            as: displaced(candidate.connection.value, newest.connection.value),
          }))),
    ],
  };
};

/** When a listener was last heard from: the later of connecting and pinging. */
export const heardAt = (listener: Current<unknown>): DateTime.Utc =>
  Option.match(listener.lastPing, {
    onNone: () => listener.connection.value.connectedAt,
    onSome: (ping) => DateTime.max(ping, listener.connection.value.connectedAt),
  });

/** Whether a listener heard from at `heard` counts as online at `now`. */
export const isOnline = (heard: DateTime.Utc, now: DateTime.Utc): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(heard) <
  Duration.toMillis(onlineWithin);
