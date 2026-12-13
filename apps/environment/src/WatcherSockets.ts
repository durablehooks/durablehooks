/**
 * The environment object's side of a watcher's socket (docs/relay.md,
 * section 1, "Watchers"): the upgrade a watcher arrives with, which
 * `RelaySockets.ts` hands over once it has checked what every relay socket
 * must; the frames a watcher may send; and `publish`, which sends every
 * watcher the rows of the change log written since it was last sent any.
 *
 * Watchers are not listeners. Their sockets carry the tag `watcher`, never
 * `listener`, so nothing that picks the listener (presence, the nudge, the
 * takeover, who may `Take`) ever sees one.
 *
 * Nothing about a watcher is kept in memory. Its socket is accepted with
 * the hibernation API, and its attachment holds the principal the API
 * Worker let in, when it connected, and the sequence of the last row it was
 * sent. `publish` reads that, sends the rows after it and writes the new
 * sequence back, socket by socket, so a watcher that a send failed for is
 * sent the same rows next time. The rules it applies are `Watcher.ts`'s.
 *
 * Rows reach watchers "as written" because `EnvironmentCore` runs `publish`
 * after every call and handler that can write to the change log, whether
 * it succeeded or not. With nobody watching it costs one
 * `getWebSockets("watcher")`. It never fails the call it follows. A
 * watcher it could not send its rows to (the log could not be read, or
 * the send failed) is closed with 1011: its sequence did not move, so it
 * connects again and asks from where it was. Left open it would look
 * healthy, its heartbeat answered, and be owed rows until some later
 * change happened to bring them. Two publishes that overlap may send a
 * row twice; a watcher skips a sequence it has seen.
 *
 * Watchers are also told when who is listening changes (`ListenerChanged`,
 * through `announceListener`), which `RelaySockets.ts` asks for when a
 * listener is let in and when one closes. It is a nudge with no sequence,
 * so nothing is written for it: a watcher that misses one (it was not
 * connected, or the send failed) reads presence when it next connects, or
 * on the dashboard's half-minute read.
 *
 * Watchers set no timer, and the object's one alarm stays with `Wakeup`. A
 * socket past its hour, or whose attachment does not read, is closed with
 * 4003 whenever `publish` or a newcomer's arrival comes across it.
 *
 * The runtime's handlers are not checked by the types: the upgrade (let
 * in, refused for its query, refused as one too many), a watcher's `ping`
 * sent as bytes, any other frame from one (closed with 1007) and its close
 * are each reached by `apps/environment/test/Watching.test.ts`, on the
 * object in Bun; a watcher's upgrade through the real runtime by
 * `test/integration/relay.test.ts`. The 503 for a log
 * that cannot be read is not, nor the 1011 for rows that could not be
 * sent: nothing in a test makes SQLite refuse a read, or a send fail.
 */
import {
  Change,
  CloseCode,
  heartbeatSeconds,
  ListenerChanged,
  ping,
  pong,
  protocolVersion,
  replayLimit,
  Watch,
  WatchFrame,
  type WatchDown,
  Watching,
  watcherLimit,
} from "@durablehooks/api/Relay";
import * as Listener from "@durablehooks/delivery/domain/Listener";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { Logged } from "@durablehooks/sqlite/ChangeLog";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { DateTime, Effect, Option, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import type { ObjectSockets, Socket } from "./ObjectSockets.ts";
import * as Watcher from "./Watcher.ts";

const encodeFrame = Schema.encodeSync(WatchFrame);
const decodeWatch = Schema.decodeUnknownOption(Watch);

/** How the object reads its change log, over its own database. */
export interface ChangeLogReader {
  readonly latest: Effect.Effect<number, PersistenceError>;
  readonly after: (
    sequence: number,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Logged>, PersistenceError>;
}

const refuse = (status: number, text: string) =>
  HttpServerResponse.text(text, { status });

/** A row of the log as the frame a watcher is sent. */
const changeOf = (row: Logged): WatchDown =>
  new Change({
    sequence: row.seq,
    occurredAt: row.occurredAt,
    kind: row.kind,
    subjectId: row.subjectId,
    payload: row.payload,
  });

/**
 * Builds the watcher's handlers on an instance's sockets and its change
 * log. Runs when the instance starts; keeps nothing but what it was given.
 */
export const make = (
  sockets: ObjectSockets["Service"],
  access: Effect.Effect<boolean>,
  log: ChangeLogReader,
) => {
  const send = (socket: Socket, frame: WatchDown) =>
    socket.send(encodeFrame(frame));

  /** Closes a socket; one already closed is passed over. */
  const close = (socket: Socket, code: number, reason: string) =>
    socket.close(code, reason);

  /**
   * The watchers, as the runtime reports them now. Sockets that should not
   * be open (aged, unreadable) are closed on the way.
   */
  const watchers = Effect.gen(function* () {
    const watching = yield* sockets.list(Watcher.watcherTag);
    if (watching.length === 0) {
      return [];
    }
    const now = yield* DateTime.now;
    const candidates = yield* Effect.forEach(watching, (socket) =>
      Effect.map(
        Effect.option(socket.getAttachment(Watcher.WatcherAttachmentWire)),
        (attachment): Watcher.Candidate<Socket> => ({
          socket,
          open: socket.isOpen(),
          attachment,
        }),
      ),
    );
    const sorted = Watcher.sort(candidates, now);
    for (const socket of sorted.retire) {
      yield* close(socket, CloseCode.aged, "aged");
    }
    return sorted.live;
  });

  // Check only with live watchers, once per page before any rows leave.
  const authorized = (live: ReadonlyArray<Watcher.Live<Socket>>) =>
    Effect.gen(function* () {
      if (live.length === 0) return false;
      if (yield* access) return true;
      for (const watcher of live)
        yield* close(watcher.socket, 1001, "Environment unavailable.");
      return false;
    });

  /** Closes a watcher that could not be sent what it is owed. */
  const fail = (socket: Socket) =>
    close(
      socket,
      CloseCode.failed,
      "Could not send the changes. Connect again.",
    );

  /**
   * Sends one watcher the rows it is owed of those read, and moves its
   * sequence on. Answers its new sequence; one that could not be sent to
   * is closed, and is left out of later pages of this publish.
   */
  const sendDue = (
    watcher: Watcher.Live<Socket>,
    sequence: number,
    rows: ReadonlyArray<Logged>,
  ): Effect.Effect<Option.Option<number>> => {
    const due = Watcher.due(rows, sequence);
    const last = due.at(-1);
    if (last === undefined) {
      return Effect.succeed(Option.some(sequence));
    }
    return Effect.gen(function* () {
      for (const row of due) {
        yield* send(watcher.socket, changeOf(row));
      }
      yield* watcher.socket
        .setAttachment(Watcher.WatcherAttachmentWire, {
          ...watcher.attachment,
          sequence: last.seq,
        })
        .pipe(Effect.orDie);
      return Option.some(last.seq);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "relay: could not send a watcher its rows",
          cause,
        ).pipe(
          Effect.andThen(fail(watcher.socket)),
          Effect.as(Option.none<number>()),
        ),
      ),
    );
  };

  /**
   * Sends every watcher the rows written after its sequence, a page at a
   * time, until each has all there is. Fails only if the log cannot be
   * read: then every watcher still owed rows is closed, and the caller
   * logs the failure.
   */
  const publish = Effect.gen(function* () {
    const live = yield* watchers;
    if (live.length === 0) {
      return;
    }
    // This call's own copy of where each watcher is; the attachment, which
    // `sendDue` writes, is the record.
    let at = live.map((watcher) => ({
      watcher,
      sequence: Option.some(watcher.attachment.sequence),
    }));
    let from = Watcher.from(live);
    for (;;) {
      const rows = yield* log
        .after(from, replayLimit)
        .pipe(
          Effect.tapError(() =>
            Effect.forEach(at, ({ watcher, sequence }) =>
              Option.isSome(sequence) ? fail(watcher.socket) : Effect.void,
            ),
          ),
        );
      if (!(yield* authorized(live))) return;
      at = yield* Effect.forEach(at, ({ watcher, sequence }) =>
        Option.match(sequence, {
          onNone: () => Effect.succeed({ watcher, sequence }),
          onSome: (current) =>
            Effect.map(sendDue(watcher, current, rows), (next) => ({
              watcher,
              sequence: next,
            })),
        }),
      );
      const last = rows.at(-1);
      if (last === undefined || rows.length < replayLimit) {
        return;
      }
      from = last.seq;
    }
  }).pipe(Effect.withSpan("WatcherSockets.publish"));

  /**
   * The upgrade of a watcher, once `RelaySockets.fetch` has checked who is
   * connecting and the protocol's version. Sent `Watching` first, then the
   * rows it asked for, before the 101 is returned.
   */
  const accept = Effect.fn("WatcherSockets.accept")(function* (
    principal: Principal,
    query: Readonly<Record<string, string>>,
  ) {
    const watch = decodeWatch(query);
    if (Option.isNone(watch)) {
      return refuse(400, "The relay's query is not valid.");
    }
    const live = yield* watchers;
    if (!Watcher.admits(live.length)) {
      // A refused upgrade cannot be told apart from no server, so the
      // socket is opened to say why it closes.
      const [response, socket] = yield* sockets.upgrade();
      yield* close(
        socket,
        CloseCode.full,
        `This environment has ${watcherLimit} watchers, as many as it allows. Try again later.`,
      );
      return response;
    }
    const latest = yield* Effect.option(
      log.latest.pipe(
        Effect.tapError((error) =>
          Effect.logError("relay: could not read the change log", error),
        ),
      ),
    );
    if (Option.isNone(latest)) {
      return refuse(503, "The environment could not be read. Try again.");
    }
    const start = Watcher.start(watch.value.events, latest.value);
    yield* Effect.annotateCurrentSpan({
      "durablehooks.relay.watcher.after": start.after,
      "durablehooks.relay.watcher.missed": start.missed,
    });

    const [response, socket] = yield* sockets.upgrade({
      tags: [Watcher.watcherTag],
    });
    yield* socket
      .setAttachment(Watcher.WatcherAttachmentWire, {
        principal,
        connectedAt: yield* DateTime.now,
        sequence: start.after,
      })
      // Our own Schema failing to encode our own value is a defect.
      .pipe(Effect.orDie);
    yield* send(
      socket,
      new Watching({
        heartbeatSeconds,
        reconnectWithinSeconds: Listener.socketLifetimeSeconds,
        after: start.after,
        missed: start.missed,
      }),
    );
    // The rows it asked for, and any another watcher is owed.
    yield* publish.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("relay: could not catch a watcher up", cause),
      ),
    );
    return response;
  });

  /**
   * A frame from a watcher. The runtime answers a text `ping` itself; one
   * that reaches here (sent as bytes) is answered too. Anything else is
   * not this protocol: a watcher sends nothing else.
   */
  const webSocketMessage = (socket: Socket, message: string | ArrayBuffer) =>
    Effect.gen(function* () {
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      if (text === ping) {
        return yield* socket.send(pong);
      }
      yield* Effect.logWarning("relay: a watcher sent a frame", {
        length: text.length,
      });
      return yield* close(
        socket,
        CloseCode.unreadable,
        `A watcher sends nothing but ping in relay protocol ${protocolVersion}.`,
      );
    });

  /**
   * Tells every watcher that who is listening changed. A send that fails
   * is logged and passed over: the frame is a nudge, owed to nobody, and
   * the watcher's next read of presence says the same.
   */
  const announceListener = Effect.gen(function* () {
    const live = yield* watchers;
    if (!(yield* authorized(live))) return;
    for (const watcher of live) {
      yield* send(watcher.socket, new ListenerChanged({})).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "relay: could not tell a watcher the listener changed",
            cause,
          ),
        ),
      );
    }
  }).pipe(Effect.withSpan("WatcherSockets.announceListener"));

  /** Whether `socket` is a watcher's, by its tag. */
  const isWatcher = (socket: Socket) =>
    Effect.map(socket.tags, (tags) => tags.includes(Watcher.watcherTag));

  return { accept, publish, announceListener, webSocketMessage, isWatcher };
};
