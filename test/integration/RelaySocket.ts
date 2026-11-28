/**
 * A relay socket for the integration tests: Bun's own WebSocket, opened the
 * way `dh listen` opens it (the API's address as `ws://`, the credential as
 * a bearer header), with every message and the close kept so a test can
 * wait for them in order. It speaks the frames of `@durablehooks/api/Relay`
 * and nothing more: what a machine does with them is `dh listen`'s, tested
 * in its own layers.
 */
import * as ListenerId from "@durablehooks/api/ListenerId";
import { type Down, DownFrame } from "@durablehooks/api/Relay";
import { Deferred, Duration, Effect, Queue, Schema, type Scope } from "effect";

export interface Closed {
  readonly code: number;
  readonly reason: string;
}

export interface RelaySocket {
  readonly raw: WebSocket;
  /** The next text message, as it came. */
  readonly nextText: Effect.Effect<string>;
  /** The next message, decoded as a frame. */
  readonly nextFrame: Effect.Effect<Down>;
  /** Every message received so far and not yet taken, without waiting. */
  readonly pending: Effect.Effect<ReadonlyArray<string>>;
  /** How it was closed, once it is. */
  readonly closed: Effect.Effect<Closed>;
  readonly send: (
    data: string | Uint8Array<ArrayBuffer>,
  ) => Effect.Effect<void>;
  /** Closes it from this side and waits for the handshake to finish. */
  readonly close: (code?: number) => Effect.Effect<Closed>;
}

/** The socket did not open: refused, or nothing there. */
export class NotOpened extends Schema.TaggedError<NotOpened>()("NotOpened", {
  message: Schema.String,
}) {}

const decodeDown = Schema.decodeUnknownSync(DownFrame);

/** The query a listener connects with. */
export const query = (
  listener: string,
  machine: string,
  protocol = "1",
): string => new URLSearchParams({ protocol, listener, machine }).toString();

/** Opens a socket, closed when the scope closes. */
export const open = (
  url: string,
  options: { readonly headers?: Record<string, string> } = {},
): Effect.Effect<RelaySocket, NotOpened, Scope.Scope> =>
  Effect.gen(function* () {
    const messages = yield* Queue.unbounded<string>();
    const closed = yield* Deferred.make<Closed>();
    const opened = yield* Deferred.make<void, NotOpened>();
    const raw = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const socket = new WebSocket(url, {
          headers: options.headers ?? {},
        } as unknown as string[]);
        socket.binaryType = "arraybuffer";
        socket.addEventListener("open", () =>
          Deferred.doneUnsafe(opened, Effect.void),
        );
        socket.addEventListener("message", (event) =>
          Queue.offerUnsafe(
            messages,
            typeof event.data === "string"
              ? event.data
              : new TextDecoder().decode(event.data as ArrayBuffer),
          ),
        );
        socket.addEventListener("error", (event) =>
          Deferred.doneUnsafe(
            opened,
            Effect.fail(
              new NotOpened({
                message: String((event as ErrorEvent).message ?? "error"),
              }),
            ),
          ),
        );
        socket.addEventListener("close", (event) => {
          Deferred.doneUnsafe(
            opened,
            Effect.fail(new NotOpened({ message: `closed ${event.code}` })),
          );
          Deferred.doneUnsafe(
            closed,
            Effect.succeed({ code: event.code, reason: event.reason }),
          );
        });
        return socket;
      }),
      (socket) => Effect.sync(() => socket.close(1000)),
    );
    yield* Deferred.await(opened).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(10),
        orElse: () => Effect.fail(new NotOpened({ message: "timed out" })),
      }),
    );
    const within = <A>(what: string, effect: Effect.Effect<A>) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(10),
          orElse: () => Effect.die(new Error(`no ${what} within 10 seconds`)),
        }),
      );
    const nextText = within("message", Queue.take(messages));
    return {
      raw,
      nextText,
      nextFrame: Effect.map(nextText, (text) => decodeDown(text)),
      pending: Queue.clear(messages),
      closed: within("close", Deferred.await(closed)),
      send: (data) => Effect.sync(() => raw.send(data)),
      close: (code = 1000) =>
        Effect.andThen(
          Effect.sync(() => raw.close(code)),
          within("close", Deferred.await(closed)),
        ),
    } satisfies RelaySocket;
  });

/** A new listener identifier, as a `dh listen` process makes one. */
export const newListener = ListenerId.generate;
