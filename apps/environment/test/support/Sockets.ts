/**
 * The runtime's WebSockets for the harness (`ObjectHarness.ts`): the
 * `ObjectSockets` port as workerd's hibernation API fills it, and the far
 * end of each socket, which a test holds as a `Client`, as `dh listen`, `dh
 * tail` or the dashboard holds theirs.
 *
 * What the object's code depends on, modelled as workerd does it:
 *
 * - **Accepted with tags and an attachment.** `upgrade` accepts a socket
 *   with its tags and answers 101. The attachment is kept as a structured
 *   clone of its encoded form, and refused past 2,048 bytes, workerd's
 *   limit (measured here as the encoded form's JSON, close to the size
 *   workerd measures). Reading one never set fails, as workerd's `null`
 *   does through Alchemy.
 * - **Listed from the runtime, never by identity.** `list` gives every
 *   socket ever accepted with the tag, those closing and closed among them
 *   (workerd lists a dead socket for a while; here, for good), and a fresh
 *   object for each, as the runtime may hand the same socket over as two.
 * - **Closing is a handshake.** When the object closes a socket, it is
 *   closing (`isOpen` false) until its client answers, which a client does
 *   at once, as Bun's and a browser's do: the runtime then calls
 *   `webSocketClose` with the client's echo of the code. When the client
 *   closes first, the runtime calls `webSocketClose` with its code (1005
 *   when it gave none), and what the object closes it with there is the
 *   answer the client is told. A cut is reported as 1006, not clean, and
 *   nothing reaches the client after it. workerd refuses a close code it
 *   may not send (1005, 1006, 1015, 1004, outside 1000 to 4999) or a reason
 *   past 123 bytes, and refuses to close twice; the object's adapter passes
 *   over the refusal (`EnvironmentLive.ts`), so here nothing happens.
 * - **Sending after closing is a defect.** workerd throws on `send` once
 *   the object has closed the socket, and Alchemy's `send` does not catch
 *   it.
 * - **The heartbeat is the runtime's.** With `autoRespond`'s pair, a text
 *   frame exactly equal to its request is answered by the runtime without
 *   the object, and the time it was answered is the socket's `lastPing`.
 *   Anything else, the same text sent as bytes included, reaches
 *   `webSocketMessage`.
 *
 * The runtime's handlers are the harness's (`bind`): it runs each one at a
 * time with the object's other calls. The client's answer to a close the
 * object made is delivered once the call that made it has ended
 * (`answer`), which the harness runs after every call.
 */
import {
  type Down,
  DownFrame,
  type WatchDown,
  WatchFrame,
} from "@durablehooks/api/Relay";
import { Clock, Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { ObjectSockets, type Socket } from "../../src/ObjectSockets.ts";

export interface Closed {
  readonly code: number;
  readonly reason: string;
}

/** workerd's limit on a socket's attachment, in bytes. */
const attachmentLimit = 2048;
/** workerd's limit on a close's reason, in bytes. */
const reasonLimit = 123;

/** Whether workerd lets the object close a socket with `code`. */
const sendable = (code: number) =>
  code >= 1000 && code <= 4999 && ![1004, 1005, 1006, 1015].includes(code);

const encoder = new TextEncoder();
const decodeDown = Schema.decodeUnknownSync(DownFrame);
const decodeWatch = Schema.decodeUnknownSync(WatchFrame);

/** One socket, as the runtime keeps it. */
interface State {
  readonly tags: ReadonlyArray<string>;
  attachment: unknown;
  lastPing: Date | null;
  readyState: "open" | "closing" | "closed";
  /** Frames the object sent and the client has not read, in order. */
  readonly unread: Array<string>;
  /** What the object closed it with, once it has. */
  sentClose: Closed | null;
  /** How the client ended it: its close, or a cut. */
  clientEnd: Closed | "cut" | null;
}

/** The runtime's handlers, which a client's frames and closes reach. */
export interface Handlers {
  readonly message: (
    socket: Socket,
    message: string | ArrayBuffer,
  ) => Effect.Effect<void>;
  readonly close: (
    socket: Socket,
    code: number,
    reason: string,
    wasClean: boolean,
  ) => Effect.Effect<void>;
}

/** The far end of one socket, as a test holds it. */
export interface Client {
  /** Whether it is open, as the client sees it. */
  readonly isOpen: () => boolean;
  /** The next frame the object sent, as text. Dies if there is none. */
  readonly nextText: Effect.Effect<string>;
  /** The next frame, as a listener reads it. */
  readonly nextFrame: Effect.Effect<Down>;
  /** The next frame, as a watcher reads it. */
  readonly nextWatch: Effect.Effect<WatchDown>;
  /** The frames sent and not yet read. */
  readonly pending: () => ReadonlyArray<string>;
  /** How the object closed it, as the client was told, or `null`. */
  readonly closed: () => Closed | null;
  /** Sends a frame: text, or bytes. */
  readonly send: (data: string | Uint8Array) => Effect.Effect<void>;
  /**
   * Closes it from this side, and answers what the object closed it with
   * in reply. With `null`, the close carries no code, which the object is
   * told as 1005.
   */
  readonly close: (code?: number | null) => Effect.Effect<Closed>;
  /** Drops the connection with no close, as a network that gives up does. */
  readonly cut: Effect.Effect<void>;
}

export const make = () => {
  const accepted: Array<State> = [];
  let autoResponse: { request: string; response: string } | null = null;
  /** Sockets the object closed, whose clients have yet to answer. */
  const answering: Array<State> = [];
  let handlers: Handlers | null = null;
  const bound = () => {
    if (handlers === null) {
      throw new Error("the sockets' handlers were never bound");
    }
    return handlers;
  };

  /** The socket as the object is handed it: a new object every time. */
  const view = (state: State): Socket => ({
    send: (data) =>
      Effect.suspend(() => {
        if (state.sentClose !== null || state.readyState === "closed") {
          return Effect.die(
            new TypeError("Can't call WebSocket send() after close()."),
          );
        }
        state.unread.push(data);
        return Effect.void;
      }),
    close: (code, reason) =>
      Effect.sync(() => {
        // What workerd refuses, the adapter passes over: nothing happens.
        if (state.readyState === "closed" || state.sentClose !== null) return;
        if (!sendable(code)) return;
        if (encoder.encode(reason).byteLength > reasonLimit) return;
        state.sentClose = { code, reason };
        if (state.clientEnd !== null) {
          // The answer to the client's own close: the handshake is done.
          state.readyState = "closed";
        } else {
          state.readyState = "closing";
          answering.push(state);
        }
      }),
    isOpen: () => state.readyState === "open",
    tags: Effect.sync(() => [...state.tags]),
    lastPing: Effect.sync(() => state.lastPing),
    setAttachment: (schema, value) =>
      Effect.flatMap(Schema.encodeUnknownEffect(schema)(value), (encoded) =>
        Effect.suspend(() => {
          const size = encoder.encode(JSON.stringify(encoded)).byteLength;
          if (size > attachmentLimit) {
            return Effect.fail(
              new Error(
                `an attachment of ${size} bytes, past workerd's ${attachmentLimit}`,
              ),
            );
          }
          state.attachment = structuredClone(encoded);
          return Effect.void;
        }),
      ),
    getAttachment: (schema) =>
      state.attachment === undefined
        ? Effect.fail(new Error("WebSocket attachment is missing"))
        : Schema.decodeUnknownEffect(schema)(structuredClone(state.attachment)),
  });

  /**
   * Delivers each client's answer to a close the object made: the runtime
   * calls `webSocketClose` with its echo, and the socket is closed.
   */
  const answer: Effect.Effect<void> = Effect.gen(function* () {
    while (answering.length > 0) {
      for (const state of answering.splice(0, answering.length)) {
        if (state.clientEnd !== null || state.sentClose === null) continue;
        state.clientEnd = state.sentClose;
        yield* bound().close(
          view(state),
          state.sentClose.code,
          state.sentClose.reason,
          true,
        );
        state.readyState = "closed";
      }
    }
  });

  const clientOf = (state: State): Client => {
    const next = Effect.suspend(() => {
      const text = state.unread.shift();
      return text === undefined
        ? Effect.die(new Error("the object sent nothing more on this socket"))
        : Effect.succeed(text);
    });
    const ended = () => {
      if (state.clientEnd !== null) {
        throw new Error("this socket's client has already ended it");
      }
    };
    return {
      isOpen: () => state.clientEnd === null && state.sentClose === null,
      nextText: next,
      nextFrame: Effect.map(next, decodeDown),
      nextWatch: Effect.map(next, decodeWatch),
      pending: () => [...state.unread],
      closed: () => (state.clientEnd === "cut" ? null : state.sentClose),
      send: (data) =>
        Effect.gen(function* () {
          ended();
          if (state.sentClose !== null) {
            throw new Error("this socket was closed by the object");
          }
          if (
            typeof data === "string" &&
            autoResponse !== null &&
            data === autoResponse.request
          ) {
            state.lastPing = new Date(yield* Clock.currentTimeMillis);
            state.unread.push(autoResponse.response);
            return;
          }
          yield* bound().message(
            view(state),
            typeof data === "string" ? data : data.slice().buffer,
          );
          yield* answer;
        }),
      close: (code = 1000) =>
        Effect.gen(function* () {
          ended();
          const told = { code: code ?? 1005, reason: "" };
          state.clientEnd = told;
          if (state.sentClose === null) state.readyState = "closing";
          yield* bound().close(view(state), told.code, told.reason, true);
          state.readyState = "closed";
          yield* answer;
          if (state.sentClose === null) {
            return yield* Effect.die(
              new Error("the object never answered the close"),
            );
          }
          return state.sentClose;
        }),
      cut: Effect.gen(function* () {
        ended();
        state.clientEnd = "cut";
        state.readyState = "closed";
        yield* bound().close(view(state), 1006, "", false);
        yield* answer;
      }),
    };
  };

  const port = ObjectSockets.of({
    list: (tag) =>
      Effect.sync(() =>
        accepted
          .filter((state) => tag === undefined || state.tags.includes(tag))
          .map(view),
      ),
    upgrade: (options) =>
      Effect.sync(() => {
        const state: State = {
          tags: [...(options?.tags ?? [])],
          attachment: undefined,
          lastPing: null,
          readyState: "open",
          unread: [],
          sentClose: null,
          clientEnd: null,
        };
        accepted.push(state);
        return [
          HttpServerResponse.empty({ status: 101 }),
          view(state),
        ] as const;
      }),
    autoRespond: (request, response) =>
      Effect.sync(() => {
        autoResponse = { request, response };
      }),
  });

  return {
    port,
    /** Gives the runtime's handlers, once the object is built. */
    bind: (given: Handlers) => {
      handlers = given;
    },
    answer,
    /** How many sockets were ever accepted. */
    count: () => accepted.length,
    /** The client of the socket accepted `index`th, from 0. */
    clientAt: (index: number): Client => {
      const state = accepted[index];
      if (state === undefined) throw new Error(`no socket ${index}`);
      return clientOf(state);
    },
  };
};

export type Sockets = ReturnType<typeof make>;
