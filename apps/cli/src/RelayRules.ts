/**
 * The rules every relay socket `dh` holds follows, whichever kind it is:
 * `dh listen`'s, a listener, and `dh tail`'s, a watcher (docs/relay.md,
 * section 1). Each command's own rules (`ListenRules.ts`, `TailRules.ts`)
 * add the closes that mean something only to it, and fall back on these.
 * Pure, so each is tested in a table; `RelaySocket.ts` holds the socket.
 *
 * - A close it did not ask for is followed by a new connection: at once
 *   after 4003 (the socket reached its age), otherwise after a wait that
 *   starts at 1 second and doubles to 30, jittered, and starts over once a
 *   connection has been answered with its first frame.
 * - It stops on 4002 (this `dh` is too old) and on 1007 or 1008 (the
 *   object could not read a frame this `dh` sent, so it is out of step with
 *   the protocol): connecting again would be refused the same way.
 * - Before each connection the API is asked first. A failure that may pass,
 *   such as a 503 or nothing answering, is waited out on the same backoff as
 *   a dropped socket (`isPassing`); any other stops the command.
 */
import { CloseCode } from "@durablehooks/api/Relay";
import { Predicate } from "effect";

/** How a connection ended. */
export type Ending =
  /** The socket was closed, with this code. */
  | { readonly _tag: "Closed"; readonly code: number; readonly reason: string }
  /** No `pong` came in time: the connection is dead, and was dropped. */
  | { readonly _tag: "Silent" }
  /** It never opened, or the API could not be asked first. */
  | { readonly _tag: "NotOpened"; readonly why: string };

/** Why a socket of either kind stops: this `dh` and the relay disagree. */
export type ProtocolStop =
  | { readonly _tag: "Outdated" }
  /** The object could not read a frame this `dh` sent. */
  | { readonly _tag: "Unreadable"; readonly code: number };

/** What to do once a connection has ended. */
export type Next<Stop> =
  | { readonly _tag: "Stop"; readonly stop: Stop }
  | { readonly _tag: "Reconnect"; readonly at: "once" | "backoff" };

/**
 * The standard closes for a frame that could not be read (RFC 6455: 1007,
 * data not as the protocol says; 1008, a policy broken). The object gives
 * the first to a socket that sends what it does not decode.
 */
const unreadable: ReadonlySet<number> = new Set([
  CloseCode.unreadable,
  CloseCode.violation,
]);

/** What any relay socket does after `ending`, once its own closes are read. */
export const afterClose = (ending: Ending): Next<ProtocolStop> => {
  if (ending._tag !== "Closed") {
    return { _tag: "Reconnect", at: "backoff" };
  }
  if (unreadable.has(ending.code)) {
    return { _tag: "Stop", stop: { _tag: "Unreadable", code: ending.code } };
  }
  switch (ending.code) {
    case CloseCode.unsupported:
      return { _tag: "Stop", stop: { _tag: "Outdated" } };
    case CloseCode.aged:
      return { _tag: "Reconnect", at: "once" };
    default:
      return { _tag: "Reconnect", at: "backoff" };
  }
};

/** What `dh <command>` says when it stops because of the protocol. */
export const protocolStopMessage = (
  stop: ProtocolStop,
  command: string,
): string => {
  switch (stop._tag) {
    case "Outdated":
      return `Stopped: this dh is too old for the environment's relay. Update dh, then run dh ${command} again.`;
    case "Unreadable":
      return `Stopped: the environment could not read what dh sent (closed with ${stop.code}). Update dh, then run dh ${command} again.`;
  }
};

/** How a connection ended, as the line that says it was lost. */
export const endingText = (ending: Ending): string => {
  switch (ending._tag) {
    case "Closed":
      return `closed with ${ending.code}`;
    case "Silent":
      return "no answer to the heartbeat";
    case "NotOpened":
      return "could not open the relay connection";
  }
};

/**
 * What `dh listen` and `dh tail` say on stderr when the connection was
 * lost: how it ended, and how soon they connect again.
 */
export const lostLine = (ending: Ending, retryInMillis: number): string =>
  `Connection lost (${endingText(ending)}); reconnecting in ${Math.ceil(retryInMillis / 1000)}s`;

/**
 * How many connections in a row have failed, once one has ended: the count
 * starts over when that one was answered, so the next wait is the shortest.
 */
export const failuresAfter = (failures: number, answered: boolean): number =>
  answered ? 0 : failures;

/**
 * Whether a failure of a call to the API may pass if it is made again
 * later: the API answered 503, or nothing answered. Any other failure (a
 * refused credential, an environment that is not the caller's) is the
 * command's, and stops it.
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

/**
 * The relay's address for an environment: the API's, as `ws://` or
 * `wss://`, with the query that says what kind of socket this is.
 */
export const relayUrl = (
  apiUrl: string,
  environmentId: string,
  query: Readonly<Record<string, string>>,
): string => {
  const url = new URL(
    `/v1/environments/${encodeURIComponent(environmentId)}/relay`,
    apiUrl.replace(/^http/, "ws"),
  );
  url.search = new URLSearchParams(query).toString();
  return url.toString();
};
