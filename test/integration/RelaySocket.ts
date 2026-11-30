/**
 * A relay socket for the integration tests: Bun's own WebSocket, opened the
 * way `dh listen` opens it (the API's address as `ws://`, the credential as
 * a bearer header), with every message and the close kept so a test can
 * wait for them in order. It speaks the frames of `@durablehooks/api/Relay`
 * and nothing more, a listener's (`nextFrame`) or a watcher's
 * (`nextWatch`): what a machine or a dashboard does with them is theirs,
 * tested in their own layers.
 */
import * as ListenerId from "@durablehooks/delivery/domain/ListenerId";
import {
  type Down,
  DownFrame,
  type WatchDown,
  WatchFrame,
} from "@durablehooks/api/Relay";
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
  /**
   * The next frame, waiting as long as given rather than the usual 10
   * seconds: for one the object sends only when something falls due.
   */
  readonly nextFrameWithin: (wait: Duration.Duration) => Effect.Effect<Down>;
  /** The next message, decoded as a frame to a watcher. */
  readonly nextWatch: Effect.Effect<WatchDown>;
  /** Every message received so far and not yet taken, without waiting. */
  readonly pending: Effect.Effect<ReadonlyArray<string>>;
  /** How it was closed, once it is. */
  readonly closed: Effect.Effect<Closed>;
  readonly send: (
    data: string | Uint8Array<ArrayBuffer>,
  ) => Effect.Effect<void>;
  /**
   * Closes it from this side and waits for the handshake to finish. With
   * `null`, the close frame carries no code, which the other side is told
   * as 1005.
   */
  readonly close: (code?: number | null) => Effect.Effect<Closed>;
  /**
   * Drops the connection with no close frame, as a network that gives up
   * does: the other side is told 1006. Bun's own `terminate`.
   */
  readonly cut: Effect.Effect<void>;
}

/** The socket did not open: refused, or nothing there. */
export class NotOpened extends Schema.TaggedError<NotOpened>()("NotOpened", {
  message: Schema.String,
}) {}

const decodeDown = Schema.decodeUnknownSync(DownFrame);
const decodeWatch = Schema.decodeUnknownSync(WatchFrame);

/** The query a listener connects with. */
export const query = (
  listener: string,
  machine: string,
  protocol = "1",
): string => new URLSearchParams({ protocol, listener, machine }).toString();

/** The query a watcher connects with: `now`, or a sequence. */
export const watchQuery = (events: string | number, protocol = "1"): string =>
  new URLSearchParams({ protocol, events: String(events) }).toString();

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
    const within = <A>(
      what: string,
      effect: Effect.Effect<A>,
      wait = Duration.seconds(10),
    ) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: wait,
          orElse: () =>
            Effect.die(new Error(`no ${what} within ${Duration.format(wait)}`)),
        }),
      );
    const nextText = within("message", Queue.take(messages));
    return {
      raw,
      nextText,
      nextFrame: Effect.map(nextText, (text) => decodeDown(text)),
      nextWatch: Effect.map(nextText, (text) => decodeWatch(text)),
      nextFrameWithin: (wait) =>
        Effect.map(within("message", Queue.take(messages), wait), (text) =>
          decodeDown(text),
        ),
      pending: Queue.clear(messages),
      closed: within("close", Deferred.await(closed)),
      send: (data) => Effect.sync(() => raw.send(data)),
      close: (code = 1000) =>
        Effect.andThen(
          Effect.sync(() => (code === null ? raw.close() : raw.close(code))),
          within("close", Deferred.await(closed)),
        ),
      cut: Effect.sync(() =>
        (raw as unknown as { readonly terminate: () => void }).terminate(),
      ),
    } satisfies RelaySocket;
  });

/** What an upgrade request was answered, when it was not upgraded. */
export interface Refused {
  readonly status: number;
  readonly body: string;
}

/** The head and body of an HTTP answer read so far, if the head is whole. */
const parse = (received: string) => {
  const at = received.indexOf("\r\n\r\n");
  if (at === -1) return undefined;
  const head = received.slice(0, at);
  const rest = received.slice(at + 4);
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1] ?? 0);
  const length = /\r\ncontent-length: (\d+)/i.exec(head)?.[1];
  if (status === 101) return { status, body: "", whole: true };
  if (length !== undefined) {
    return {
      status,
      body: rest,
      whole: new TextEncoder().encode(rest).length >= Number(length),
    };
  }
  // Chunked, as workerd sends a body it streams: sizes and chunks in
  // turn, ending with a chunk of size 0.
  const parts = rest.split("\r\n");
  const body = parts.filter((_, index) => index % 2 === 1).join("");
  return { status, body, whole: rest.endsWith("0\r\n\r\n") };
};

/**
 * Sends an upgrade request by hand, over TCP, and reads the status and
 * body of the answer. A WebSocket that is refused only says it did not
 * open; this says how it was refused. A 101 is reported with no body, and
 * the connection dropped.
 */
export const handshake = (
  url: string,
  headers: Record<string, string> = {},
): Effect.Effect<Refused> =>
  Effect.callback<Refused>((resume) => {
    const target = new URL(url);
    const request = [
      `GET ${target.pathname}${target.search} HTTP/1.1`,
      `Host: ${target.host}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      "",
      "",
    ].join("\r\n");
    let received = "";
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      const answer = parse(received);
      resume(
        Effect.succeed({
          status: answer?.status ?? 0,
          body: answer?.body ?? "",
        }),
      );
    };
    void Bun.connect({
      hostname: target.hostname,
      port: Number(target.port),
      socket: {
        open: (socket) => {
          socket.write(request);
        },
        data: (socket, data) => {
          received += new TextDecoder().decode(data);
          if (parse(received)?.whole === true) {
            socket.end();
            finish();
          }
        },
        close: () => finish(),
        connectError: () => finish(),
      },
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(10),
      orElse: () => Effect.die(new Error("no answer within 10 seconds")),
    }),
  );

/** A new listener identifier, as a `dh listen` process makes one. */
export const newListener = ListenerId.generate;
