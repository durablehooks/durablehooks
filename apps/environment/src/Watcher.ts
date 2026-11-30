/**
 * The rules for an environment's watchers (docs/relay.md, section 1,
 * "Watchers"): sockets that are only told what happens, one `Change` per
 * row of the change log. Which of the sockets tagged `watcher` count, when
 * one is too old, how many there may be, where a connecting watcher's
 * stream starts, and which rows each is owed. They are pure, so they are
 * tested in a table; `WatcherSockets.ts` reads the runtime and applies them.
 *
 * They are here, not in a context, because what a watcher follows is the
 * change log, which the delivery and routing contexts both write and
 * neither owns. A watcher's socket lives no longer than a listener's, and
 * for the same reason (access is checked again within the hour), so its
 * age is the listener's rule (`Listener.isAged`).
 *
 * Nothing here is kept between calls. What a watcher has been sent is the
 * `sequence` in its socket's attachment, which outlives the object's
 * eviction; memory may cache it for one call, and never decides from it.
 */
import {
  type EventsFrom,
  replayLimit,
  watcherLimit,
} from "@durablehooks/api/Relay";
import * as Listener from "@durablehooks/delivery/domain/Listener";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import { type DateTime, Option, Schema } from "effect";

/** The tag every watcher's socket carries. */
export const watcherTag = "watcher";

/** What a watcher's socket carries, set when it is accepted. */
export const WatcherAttachment = Schema.Struct({
  /** Set by the API Worker in a header of its own; never by the watcher. */
  principal: Principal,
  connectedAt: Schema.DateTimeUtc,
  /** The last row of the change log it was sent, or the one it starts after. */
  sequence: Schema.Int,
});
export type WatcherAttachment = typeof WatcherAttachment.Type;

/** The attachment as it is stored: plain data the runtime can clone. */
export const WatcherAttachmentWire = Schema.toCodecJson(WatcherAttachment);

/** One of an environment's watcher sockets, as the runtime reports it now. */
export interface Candidate<Socket> {
  readonly socket: Socket;
  /** The socket is open, not closing or closed. */
  readonly open: boolean;
  /** `None` when what the socket carries is missing or does not decode. */
  readonly attachment: Option.Option<WatcherAttachment>;
}

/** A watcher that is sent rows. */
export interface Live<Socket> {
  readonly socket: Socket;
  readonly attachment: WatcherAttachment;
}

export interface Sorted<Socket> {
  /** Open, readable and younger than an hour, oldest first. */
  readonly live: ReadonlyArray<Live<Socket>>;
  /** Open, and aged or unreadable: closed as aged, so it connects again. */
  readonly retire: ReadonlyArray<Socket>;
}

/**
 * Which sockets are watchers, and which open ones to close. One that is
 * closing or closed is neither: the runtime may list it for a while.
 */
export const sort = <Socket>(
  candidates: ReadonlyArray<Candidate<Socket>>,
  now: DateTime.Utc,
): Sorted<Socket> => {
  const live: Array<Live<Socket>> = [];
  const retire: Array<Socket> = [];
  for (const candidate of candidates) {
    if (!candidate.open) continue;
    if (
      Option.isSome(candidate.attachment) &&
      !Listener.isAged(candidate.attachment.value.connectedAt, now)
    ) {
      live.push({
        socket: candidate.socket,
        attachment: candidate.attachment.value,
      });
    } else {
      retire.push(candidate.socket);
    }
  }
  return { live, retire };
};

/** Whether a newcomer may join `live` watchers: fewer than the limit. */
export const admits = (live: number): boolean => live < watcherLimit;

/** Where a connecting watcher's stream starts, and whether it missed rows. */
export interface Start {
  /** Its first `Change` is the row after this one. */
  readonly after: number;
  /** Rows it asked for will never be sent: it reads everything again. */
  readonly missed: boolean;
}

/**
 * Where the stream of a watcher that asked for `asked` starts, with the
 * newest row at `latest`. Rows it asked for are replayed only up to
 * `replayLimit`; past that, or from a sequence the log never reached, it
 * is told it missed them and starts at the newest row.
 */
export const start = (asked: EventsFrom, latest: number): Start => {
  if (asked === "now") {
    return { after: latest, missed: false };
  }
  if (asked > latest || latest - asked > replayLimit) {
    return { after: latest, missed: true };
  }
  return { after: asked, missed: false };
};

/** The lowest sequence among `live`: where a read for all of them starts. */
export const from = (live: ReadonlyArray<Live<unknown>>): number =>
  Math.min(...live.map((watcher) => watcher.attachment.sequence));

/** The rows a watcher at `sequence` is owed, of those read: the later ones. */
export const due = <Row extends { readonly seq: number }>(
  rows: ReadonlyArray<Row>,
  sequence: number,
): ReadonlyArray<Row> => rows.filter((row) => row.seq > sequence);
