/**
 * The environment object's side of the relay socket (docs/relay.md): the
 * upgrade `dh listen` arrives with, the heartbeat, the runtime's
 * `webSocket*` handlers, and presence. `EnvironmentCore` returns what `make`
 * builds beside its typed calls. The sockets themselves are the
 * `ObjectSockets` port.
 *
 * Every upgrade arrives at `fetch`, which checks what holds for any relay
 * socket (the principal the API Worker set, an upgrade, the protocol's
 * version). A query with `events` is a watcher's, which is handed to
 * `WatcherSockets.ts` from there; everything below is about listeners. A
 * watcher's socket is tagged `watcher`, never `listener`, so `listener`
 * never sees one, and `EnvironmentCore` sends a watcher's frames to
 * `WatcherSockets.ts`, not to `webSocketMessage` here.
 *
 * Sockets are accepted with the hibernation API, so the object may be
 * evicted while one stays open. Nothing about a socket is kept in memory:
 * who it is lives in its tag and attachment, and when it last pinged in the
 * runtime. Every decision is made by the delivery context's rules for a
 * listener (`@durablehooks/delivery/domain/Listener`) from what the runtime
 * says now, through `listener`, the one place that picks the listener's
 * socket. Presence, an arrival's takeover, the nudge
 * (`Waiting`) and who may `Take` all go through it.
 *
 * Deliveries travel on it as a dispatcher's do (docs/relay.md, section 2):
 * the machine asks with `Take` and is given the oldest delivery waiting for
 * a machine (`Deliveries.take`), or `Nothing`; it reports with `Outcome`,
 * which is recorded as the machine's attempt and answered with `Settled`,
 * or `Forgotten` for a delivery this environment does not have. A claimed
 * delivery is a row, not a promise held here, so an `Outcome` that arrives
 * after the object was evicted is recorded all the same.
 *
 * Watchers are told each time who is listening changes (`announce`, which
 * sends them `ListenerChanged`): once a listener's socket is let in, which
 * is also when one it replaced or took over from was retired, and when a
 * listener's socket closes. So the dashboard shows a machine connect or
 * leave as it happens, instead of at its next read of presence. A socket
 * that goes silent without closing is not announced: nothing here notices
 * it, and presence says so when next read.
 *
 * The relay keeps no timer and never sets the alarm, which belongs to the
 * sweep (`Wakeup`): a delivery nobody took falls due, and the sweep nudges
 * again. A socket that reached its age is closed when `listener` comes
 * across it.
 *
 * A frame that is not one of the protocol's is not ignored: the socket is
 * closed with 1007 and a reason, so a `dh` that speaks something else is
 * told, instead of waiting for answers that never come.
 *
 * The handlers are not checked by the types: `Environment.make` checks
 * what `EnvironmentLive` returns only against `EnvironmentRpc`, so a
 * misspelt handler compiles and is never called. `fetch`,
 * `webSocketMessage` (a `ping` the auto-response misses, `Take`,
 * `Outcome`) and `webSocketClose` (one with no code, a cut) are each
 * reached through the real runtime by `test/integration/relay.test.ts`;
 * every path of each (each frame, one that is not one, a clean close, a
 * takeover, the two refusals at the top of `fetch`, which the API Worker
 * never lets through) by `apps/environment/test/Listening.test.ts` and
 * `Taking.test.ts`, on the object in Bun. `webSocketError` only logs, and
 * no test can make the runtime call it.
 */
import {
  CloseCode,
  Connect,
  DownFrame,
  type Down,
  Forgotten,
  heartbeatSeconds,
  Job,
  Nothing,
  type Outcome,
  ping,
  pong,
  protocolVersion,
  Settled,
  Superseded,
  UpFrame,
  Waiting,
  Welcome,
} from "@durablehooks/api/Relay";
import { Presence } from "@durablehooks/api/Presence";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import * as Listener from "@durablehooks/delivery/domain/Listener";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  type ListenerAttachment,
  ListenerAttachmentWire,
  listenerTag,
  listening,
} from "./ListenerAttachment.ts";
import type { ObjectSockets, Socket } from "./ObjectSockets.ts";
import { principalHeader, PrincipalHeader } from "./PrincipalHeader.ts";

class HandoffRefused extends Schema.TaggedError<HandoffRefused>()(
  "HandoffRefused",
  {},
) {}

const encodeDown = Schema.encodeSync(DownFrame);
const decodeUp = Schema.decodeUnknownOption(UpFrame);
const decodeConnect = Schema.decodeUnknownOption(Connect);
const decodePrincipal = Schema.decodeUnknownOption(PrincipalHeader);

const refuse = (status: number, text: string) =>
  HttpServerResponse.text(text, { status });

/** The close codes a retired socket is given. */
const codeOf = (as: Listener.Retirement): number => {
  switch (as._tag) {
    case "Aged":
      return CloseCode.aged;
    case "Replaced":
      return CloseCode.replaced;
    case "Superseded":
      return CloseCode.superseded;
  }
};

/**
 * Builds the relay's handlers on an instance's sockets. Runs when the
 * instance starts, before any handler: it turns the heartbeat on.
 */
export const make = Effect.fn("RelaySockets.make")(function* <R, A>(
  sockets: ObjectSockets["Service"],
  /** Accepts a watcher's upgrade (`WatcherSockets.accept`). */
  watch: (
    principal: Principal,
    query: Readonly<Record<string, string>>,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>,
  /**
   * Tells the watchers who is listening changed
   * (`WatcherSockets.announceListener`). Never fails.
   */
  announce: Effect.Effect<void, never, A>,
  access: Effect.Effect<"active" | "revoked" | "unavailable">,
) {
  // Answered by the runtime, without waking the object (section 1).
  yield* sockets.autoRespond(ping, pong);

  const send = (socket: Socket, frame: Down) => socket.send(encodeDown(frame));

  /** Closes a socket; one already closed is passed over. */
  const close = (socket: Socket, code: number, reason: string) =>
    socket.close(code, reason);

  const retire = Effect.fn("RelaySockets.retire")(function* (
    socket: Socket,
    as: Listener.Retirement,
  ) {
    yield* Effect.annotateCurrentSpan("durablehooks.relay.retired", as._tag);
    if (as._tag === "Superseded") {
      yield* send(socket, new Superseded({ machine: as.by }));
    }
    yield* close(socket, codeOf(as), as._tag.toLowerCase());
  });

  /** Every socket tagged `listener`, as the runtime reports it now. */
  const candidates = Effect.gen(function* () {
    const listeners = yield* sockets.list(listenerTag);
    return yield* Effect.forEach(listeners, (socket) =>
      Effect.gen(function* (): Effect.fn.Return<
        Listener.Candidate<Socket, ListenerAttachment>
      > {
        const lastPing = yield* socket.lastPing;
        return {
          socket,
          open: socket.isOpen(),
          // Unreadable is not a listener: `select` retires it as aged.
          connection: yield* Effect.option(
            socket.getAttachment(ListenerAttachmentWire),
          ),
          lastPing: Option.map(Option.fromNullishOr(lastPing), (date) =>
            DateTime.fromDateUnsafe(date),
          ),
        };
      }),
    );
  });

  /**
   * The listener's socket, if there is one: the one place that picks it.
   * Sockets it finds that should not be open (aged, unreadable, displaced)
   * are closed on the way, instead of being used.
   */
  const listener = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const selection = Listener.select(yield* candidates, now);
    for (const { socket, as } of selection.retire) {
      yield* retire(socket, as);
    }
    return { now, listener: selection.listener };
  }).pipe(Effect.withSpan("RelaySockets.listener"));

  /**
   * Tells the listener there may be work: `Waiting` on its socket. False
   * when there is no listener, or its socket cannot be written to, which
   * comes to the same thing.
   */
  const nudge = Effect.gen(function* () {
    const found = yield* listener;
    if (Option.isNone(found.listener)) {
      return false;
    }
    return yield* send(found.listener.value.socket, new Waiting({})).pipe(
      Effect.as(true),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("relay: could not nudge the listener", cause).pipe(
        Effect.as(false),
      ),
    ),
    Effect.withSpan("RelaySockets.nudge"),
  );

  /** Whether `socket` is the listener's, as `listener` picks it now. */
  const isListener = Effect.fnUntraced(function* (socket: Socket) {
    const found = yield* listener;
    if (Option.isNone(found.listener)) {
      return false;
    }
    const mine = yield* Effect.option(
      socket.getAttachment(ListenerAttachmentWire),
    );
    // By what the socket carries, not by object identity: the runtime may
    // hand the same socket to a handler and to `getWebSockets` as two
    // objects. A listener's identifier and when it connected name one
    // socket.
    const current = found.listener.value.connection.value;
    return (
      Option.isSome(mine) &&
      mine.value.listener === current.listener &&
      DateTime.Equivalence(mine.value.connectedAt, current.connectedAt)
    );
  });

  /**
   * `Take`: the oldest delivery waiting for a machine, claimed for this
   * one. Only the listener may take, so a socket on its way out (displaced,
   * aged) is never handed work; it is not answered at all.
   */
  const take = Effect.fn("RelaySockets.take")(function* (
    socket: Socket,
    claims: boolean,
  ) {
    if (!(yield* isListener(socket))) {
      return yield* Effect.logInfo("relay: a Take from a socket not listening");
    }
    const deliveries = yield* Deliveries;
    const authorize = Effect.gen(function* () {
      if ((yield* access) !== "active" || !(yield* isListener(socket)))
        return yield* new HandoffRefused({});
    });
    const job = yield* deliveries.takeForListener(claims, authorize).pipe(
      Effect.catchTag("HandoffRefused", () =>
        Effect.succeed("refused" as const),
      ),
      Effect.catchTag("ListenerUpgradeRequired", () =>
        Effect.map(deliveries.legacyUpgradeReady, (ready) =>
          ready ? ("upgrade" as const) : Option.none(),
        ),
      ),
      // `Nothing` sets the machine waiting for `Waiting`, which the sweep
      // sends again once the delivery falls due.
      Effect.catch((error) =>
        Effect.logError("relay: could not take a delivery", error).pipe(
          Effect.as(Option.none()),
        ),
      ),
    );
    if (job === "upgrade") {
      return yield* close(
        socket,
        CloseCode.unsupported,
        "Update dh to take a delivery again.",
      );
    }
    if (job === "refused")
      return yield* close(socket, 1001, "Environment unavailable.");
    yield* send(
      socket,
      Option.match(job, {
        onNone: (): Down => new Nothing({}),
        onSome: (found): Down => new Job({ job: found }),
      }),
    );
  });

  /**
   * `Outcome`: the machine's attempt. Honoured from any listener socket,
   * since it is true whichever socket carries it: a request can finish
   * after its socket was replaced. The attempt starts when the outcome
   * arrives, less the duration: a laptop's clock does not order attempts.
   */
  const outcome = Effect.fn("RelaySockets.outcome")(function* (
    socket: Socket,
    reported: Outcome,
    settlementOnly: boolean,
  ) {
    const deliveries = yield* Deliveries;
    const { durationMillis } = reported;
    const correlation =
      reported.claimId === undefined ? {} : { claimId: reported.claimId };
    const startedAt = DateTime.subtractDuration(
      yield* DateTime.now,
      Duration.millis(durationMillis),
    );
    const answer = yield* deliveries
      .recordAttempt(
        {
          deliveryId: reported.deliveryId,
          ...correlation,
          startedAt,
          durationMillis,
          outcome: reported.outcome,
        },
        "listen",
      )
      .pipe(
        Effect.map(
          ({ delivery, ignored }): Down | undefined =>
            new Settled({
              deliveryId: delivery.id,
              ...correlation,
              status: delivery.status,
              ...(ignored ? { ignored: true as const } : {}),
            }),
        ),
        Effect.catchTag("DeliveryNotFound", (error) =>
          Effect.succeed<Down | undefined>(
            new Forgotten({ deliveryId: error.id, ...correlation }),
          ),
        ),
        // Unanswered, the machine keeps the outcome and sends it again on
        // its next connection.
        Effect.catch((error) =>
          Effect.logError("relay: could not record an outcome", error).pipe(
            Effect.as<Down | undefined>(undefined),
          ),
        ),
      );
    // A directory outage must not cause a completed HTTP call to be
    // retried. recordAttempt checks the outstanding claim atomically.
    // Do not disclose unrelated delivery state or offer additional work.
    if (settlementOnly) {
      // Only a failed write needs a retry. For stale reports echo just
      // the submitted IDs so the machine can discard them and keep draining.
      if (answer === undefined)
        return yield* close(socket, 1001, "Environment unavailable.");
      return yield* send(
        socket,
        answer._tag === "Settled" && !answer.ignored
          ? answer
          : new Forgotten({ deliveryId: reported.deliveryId, ...correlation }),
      );
    }
    if (answer !== undefined) {
      yield* send(socket, answer);
      // Nothing puts a pipelined listener to sleep. Wake it after the
      // final acknowledgement so the next Take can request the upgrade.
      if (
        reported.claimId === undefined &&
        answer._tag === "Settled" &&
        !answer.ignored
      ) {
        const ready = yield* deliveries.legacyUpgradeReady.pipe(
          Effect.catch((error) =>
            Effect.logError(
              "relay: could not check for a listener upgrade",
              error,
            ).pipe(Effect.as(false)),
          ),
        );
        if (ready) yield* send(socket, new Waiting({}));
      }
    }
  });

  const presence = Effect.gen(function* () {
    const found = yield* listener;
    return new Presence({
      listening: Option.getOrNull(
        Option.map(found.listener, (current) => listening(current, found.now)),
      ),
    });
  });

  /**
   * The upgrade, as the API Worker passes it on: it has checked who is
   * connecting and says so in `principalHeader`.
   */
  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // Only our own Workers reach the object, and the API Worker always sets
    // it: a request without it is our bug, refused plainly.
    const principal = decodePrincipal(request.headers[principalHeader]);
    if (Option.isNone(principal)) {
      return refuse(400, "The relay is reached through the API.");
    }
    if (request.headers["upgrade"]?.toLowerCase() !== "websocket") {
      return refuse(426, "Expected a WebSocket upgrade.");
    }
    const query = Object.fromEntries(
      new URL(request.url, "http://environment").searchParams,
    );
    if (query["protocol"] !== protocolVersion) {
      // A refused upgrade cannot be told apart from no server, so the
      // socket is opened to say why it closes.
      const [response, socket] = yield* sockets.upgrade();
      yield* close(
        socket,
        CloseCode.unsupported,
        `This environment speaks relay protocol ${protocolVersion}. Update dh.`,
      );
      return response;
    }
    if ("events" in query) {
      // The greeting alone discloses the log cursor and replay gap. Check
      // before even counting watchers, since the API upgrade can race closure.
      const permission = yield* access;
      if (permission === "revoked")
        return refuse(404, "This environment was deleted.");
      if (permission === "unavailable")
        return refuse(503, "The environment could not be read. Try again.");
      return yield* watch(principal.value, query);
    }
    const connect = decodeConnect(query);
    if (Option.isNone(connect)) {
      return refuse(400, "The relay's query is not valid.");
    }
    const { listener: id, machine } = connect.value;
    yield* Effect.annotateCurrentSpan({
      "durablehooks.relay.listener": id,
    });

    // One listener per environment (section 5).
    const current = yield* listener;
    const displaced = Listener.arrival(current.listener, {
      listener: id,
      machine,
    });
    if (Option.isSome(displaced)) {
      yield* retire(displaced.value.socket, displaced.value.as);
    }

    const [response, socket] = yield* sockets.upgrade({
      tags: [listenerTag],
    });
    yield* socket
      .setAttachment(ListenerAttachmentWire, {
        listener: id,
        machine,
        principal: principal.value,
        connectedAt: yield* DateTime.now,
      })
      // Our own Schema failing to encode our own value is a defect.
      .pipe(Effect.orDie);
    // Before the 101 is returned: it is the first frame the machine reads.
    yield* send(
      socket,
      new Welcome({
        heartbeatSeconds,
        reconnectWithinSeconds: Listener.socketLifetimeSeconds,
      }),
    );
    // This socket is the listener now, and any it displaced is closing.
    yield* announce;
    return response;
  }).pipe(Effect.withSpan("RelaySockets.fetch"));

  const webSocketMessage = (socket: Socket, message: string | ArrayBuffer) =>
    Effect.gen(function* () {
      // The runtime answers a text `ping` itself and this is never told.
      // One that reaches here anyway, such as a `ping` sent as a binary
      // message, which the auto-response does not match, is answered too.
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      if (text === ping) {
        return yield* socket.send(pong);
      }
      const frame = decodeUp(text);
      if (Option.isNone(frame)) {
        // Both sides speak this protocol's version (`Connect` checked it),
        // so the machine and this object disagree about a frame: a bug in
        // one of them. Closed, its `dh` hears why instead of waiting for an
        // answer, and stops, saying to update it (`ListenRules`).
        // Its text is not logged: a frame can carry a webhook's response.
        yield* Effect.logWarning("relay: a frame that is not one", {
          length: text.length,
        });
        return yield* close(
          socket,
          CloseCode.unreadable,
          `Not a frame of relay protocol ${protocolVersion}. Update dh.`,
        );
      }
      const permission = yield* access;
      if (
        permission === "revoked" ||
        (permission === "unavailable" && frame.value._tag === "Take")
      )
        return yield* close(socket, 1001, "Environment unavailable.");
      switch (frame.value._tag) {
        case "Take":
          return yield* take(socket, frame.value.claims === true);
        case "Outcome":
          return yield* outcome(
            socket,
            frame.value,
            permission === "unavailable",
          );
      }
    });

  /**
   * Any socket's close, a watcher's too. Completes the closing handshake
   * from this side: 1005 and 1006 are only ever reported, never sent, so
   * they are answered with 1000. A listener's close is announced to the
   * watchers, whether it was the listener or one already displaced: either
   * way, presence is worth reading again.
   */
  const webSocketClose = (
    socket: Socket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ) =>
    Effect.gen(function* () {
      yield* close(
        socket,
        code === 1005 || code === 1006 ? 1000 : code,
        reason,
      );
      const tags = yield* socket.tags;
      if (tags.includes(listenerTag)) {
        yield* announce;
      }
    });

  const webSocketError = (_socket: Socket, error: unknown) =>
    Effect.logWarning("relay: a socket failed", { error: String(error) });

  return {
    fetch,
    webSocketMessage,
    webSocketClose,
    webSocketError,
    presence,
    listener,
    nudge,
  };
});
