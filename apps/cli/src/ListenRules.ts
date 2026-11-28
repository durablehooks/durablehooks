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
 *   4002 (this `dh` is too old), and on 4004 read on the socket it is using
 *   (another process has its listener identifier). Restarting would take
 *   the environment back and forth for ever.
 *
 * Deliveries over the socket (`Waiting`, `Job`, `Nothing`, `Settled`) are
 * the next slice's: `onFrame` hands them on untouched as `Deliveries`, which
 * is where `Take` and `Outcome` are sent from.
 */
import {
  CloseCode,
  type Down,
  type Job,
  type Nothing,
  type Settled,
  type Waiting,
} from "@durablehooks/api/Relay";
import { Option } from "effect";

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
  /** Start the heartbeat at this pace. The next slice also sends `Take`. */
  | { readonly _tag: "Welcomed"; readonly heartbeatSeconds: number }
  /** Another machine is the listener; the close that follows stops `dh`. */
  | { readonly _tag: "Superseded"; readonly machine: string }
  /** A frame about deliveries, for the next slice to act on. */
  | {
      readonly _tag: "Deliveries";
      readonly frame: Waiting | Job | Nothing | Settled;
    };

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
  | { readonly _tag: "Duplicate" };

export type Next =
  | { readonly _tag: "Stop"; readonly stop: Stop }
  | { readonly _tag: "Reconnect"; readonly at: "once" | "backoff" };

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
  }
};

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
