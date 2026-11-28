/**
 * The environment object's side of the relay socket (docs/relay.md): the
 * upgrade `dh listen` arrives with, the heartbeat, the runtime's
 * `webSocket*` handlers, and presence. `EnvironmentLive` returns what `make`
 * builds beside its typed calls.
 *
 * Sockets are accepted with the hibernation API, so the object may be
 * evicted while one stays open. Nothing about a socket is kept in memory:
 * who it is lives in its tag and attachment, and when it last pinged in the
 * runtime. Every decision is made by the pure rules of `RelayListener.ts`
 * from what the runtime says now, through `listener`, the one place that
 * picks the listener's socket. Presence, an arrival's takeover and (later)
 * the nudge all go through it.
 *
 * The relay keeps no timer and never sets the alarm, which belongs to the
 * sweep (`Wakeup`). A socket that reached its age is closed when `listener`
 * comes across it.
 *
 * The handlers are not checked by the types: `make` in `EnvironmentLive`
 * checks what it returns only against `EnvironmentRpc`, so a misspelt
 * handler compiles and is never called. `fetch`, `webSocketMessage` and
 * `webSocketClose` are each reached by a test in
 * `test/integration/relay.test.ts`; `webSocketError` only logs, and no test
 * can make the runtime call it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  CloseCode,
  Connect,
  DownFrame,
  type Down,
  heartbeatSeconds,
  ping,
  pong,
  Presence,
  principalHeader,
  PrincipalHeader,
  protocolVersion,
  socketLifetimeSeconds,
  Superseded,
  UpFrame,
  Welcome,
} from "@durablehooks/api/Relay";
import type { RuntimeContext } from "alchemy";
import { DateTime, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  arrival,
  type Candidate,
  ListenerAttachmentWire,
  listenerTag,
  listening,
  type Retirement,
  select,
} from "./RelayListener.ts";

/** The `readyState` of an open WebSocket, in workerd as in the standard. */
const OPEN = 1;

const encodeDown = Schema.encodeSync(DownFrame);
const decodeUp = Schema.decodeUnknownOption(UpFrame);
const decodeConnect = Schema.decodeUnknownOption(Connect);
const decodePrincipal = Schema.decodeUnknownOption(PrincipalHeader);

/** workerd's global; the types this package loads do not declare it. */
type AutoResponsePair = Parameters<
  Cloudflare.DurableObjectState["Service"]["setWebSocketAutoResponse"]
>[0];
const autoResponsePair = (request: string, response: string) =>
  new (
    globalThis as unknown as {
      readonly WebSocketRequestResponsePair: new (
        request: string,
        response: string,
      ) => AutoResponsePair;
    }
  ).WebSocketRequestResponsePair(request, response);

const refuse = (status: number, text: string) =>
  HttpServerResponse.text(text, { status });

/** The close codes a retired socket is given. */
const codeOf = (as: Retirement): number => {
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
 * Builds the relay's handlers on an instance's state. Runs when the
 * instance starts, before any handler: it turns the heartbeat on.
 */
export const make = Effect.fn("RelaySockets.make")(function* (
  state: Cloudflare.DurableObjectState["Service"],
) {
  // Answered by the runtime, without waking the object (section 1).
  yield* state.setWebSocketAutoResponse(autoResponsePair(ping, pong));

  const send = (socket: Cloudflare.WebSocket, frame: Down) =>
    socket.send(encodeDown(frame));

  /** Closes a socket; one already closed throws, and that is fine. */
  const close = (socket: Cloudflare.WebSocket, code: number, reason: string) =>
    Effect.try(() => socket.ws.close(code, reason)).pipe(Effect.ignore);

  const retire = Effect.fn("RelaySockets.retire")(function* (
    socket: Cloudflare.WebSocket,
    as: Retirement,
  ) {
    yield* Effect.annotateCurrentSpan("durablehooks.relay.retired", as._tag);
    if (as._tag === "Superseded") {
      yield* send(socket, new Superseded({ machine: as.by }));
    }
    yield* close(socket, codeOf(as), as._tag.toLowerCase());
  });

  /** Every socket tagged `listener`, as the runtime reports it now. */
  const candidates = Effect.gen(function* () {
    const sockets = yield* state.getWebSockets(listenerTag);
    return yield* Effect.forEach(sockets, (socket) =>
      Effect.gen(function* (): Effect.fn.Return<
        Candidate<Cloudflare.WebSocket>,
        never,
        RuntimeContext
      > {
        const lastPing = yield* state.getWebSocketAutoResponseTimestamp(
          socket.ws,
        );
        return {
          socket,
          open: socket.ws.readyState === OPEN,
          // Unreadable is not a listener: `select` closes it with 4003.
          attachment: yield* Effect.option(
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
    const selection = select(yield* candidates, now);
    for (const { socket, as } of selection.retire) {
      yield* retire(socket, as);
    }
    return { now, listener: selection.listener };
  }).pipe(Effect.withSpan("RelaySockets.listener"));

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
      const [response, socket] = yield* Cloudflare.upgrade();
      yield* close(
        socket,
        CloseCode.unsupported,
        `This environment speaks relay protocol ${protocolVersion}. Update dh.`,
      );
      return response;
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
    const displaced = arrival(current.listener, { listener: id, machine });
    if (Option.isSome(displaced)) {
      yield* retire(displaced.value.socket, displaced.value.as);
    }

    const [response, socket] = yield* Cloudflare.upgrade({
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
        reconnectWithinSeconds: socketLifetimeSeconds,
      }),
    );
    return response;
  }).pipe(Effect.withSpan("RelaySockets.fetch"));

  const webSocketMessage = (
    socket: Cloudflare.WebSocket,
    message: string | ArrayBuffer,
  ) =>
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
        return yield* Effect.logWarning("relay: a frame that is not one");
      }
      // Deliveries over the socket (`Take`, `Outcome`) come in the next
      // slice; until then a frame is read and set aside.
      yield* Effect.logInfo("relay: a frame not handled yet", {
        tag: frame.value._tag,
      });
    });

  const webSocketClose = (
    socket: Cloudflare.WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ) =>
    // Completes the closing handshake from this side. 1005 and 1006 are
    // only ever reported, never sent, so they are answered with 1000.
    close(socket, code === 1005 || code === 1006 ? 1000 : code, reason);

  const webSocketError = (_socket: Cloudflare.WebSocket, error: unknown) =>
    Effect.logWarning("relay: a socket failed", { error: String(error) });

  return {
    fetch,
    webSocketMessage,
    webSocketClose,
    webSocketError,
    presence,
    listener,
  };
});
