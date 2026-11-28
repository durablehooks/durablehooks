/**
 * The spike's listener: what `dh listen` would be, in Effect on Bun.
 *
 * It holds one WebSocket to a relay object, opened with
 * `Socket.makeWebSocket` and the bearer token in a header, and follows
 * `docs/relay.md` section 1:
 *
 * - On `Welcome` it sends again every outcome that was never `Settled`, then
 *   `Take`. On `Waiting` and after each `Settled` it sends `Take` again.
 * - A `Job` is sent to the local app over HTTP. The request runs in the
 *   listener's own scope, not the connection's, so a drop does not cancel
 *   it: its `Outcome` waits for the next connection.
 * - It sends `ping` every `heartbeatMillis` and drops the socket when no
 *   `pong` comes within `pongTimeoutMillis`.
 * - After a drop it connects again, waiting on a jittered exponential
 *   schedule that starts over once a connection has been welcomed. Close
 *   4003 reconnects at once; 4001 (after `Superseded`) and 4002 stop it.
 * - It keeps its listener identifier across reconnects.
 *
 * It reports what happens as `ListenerEvent`s, for `run.ts` to time, and
 * exposes the Bun `WebSocket` it is using, so a scenario can check that the
 * same socket object is still open after the object was evicted.
 *
 * Spike shortcuts: one `Take` in flight and one job at a time (the design
 * says six), and outcomes are classified with a few lines here instead of
 * the product's `HttpSender`.
 */
import * as BunSocket from "@effect/platform-bun/BunSocket";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Random,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Socket from "effect/socket/Socket";
import {
  CloseCode,
  type DeliveryId,
  type DispatchJob,
  type Down,
  DownFrame,
  type ListenerId,
  Outcome,
  ping,
  pong,
  Responded,
  Take,
  TimedOut,
  Unreachable,
  type Up,
  UpFrame,
} from "./Protocol.ts";

export interface ListenerOptions {
  /** `ws://.../relay/<name>`, without the query. */
  readonly url: string;
  /** Sent as `Authorization: Bearer <token>`; none when undefined. */
  readonly token: string | undefined;
  readonly listenerId: ListenerId;
  readonly machine: string;
  /** How often to send `ping`. 0 sends none. */
  readonly heartbeatMillis: number;
  readonly pongTimeoutMillis: number;
  readonly backoffBaseMillis: number;
  readonly backoffMaxMillis: number;
  readonly openTimeoutMillis: number;
}

export const defaults = {
  heartbeatMillis: 30_000,
  pongTimeoutMillis: 10_000,
  backoffBaseMillis: 1_000,
  backoffMaxMillis: 30_000,
  openTimeoutMillis: 10_000,
} as const;

export type ListenerEvent = { readonly at: number } & (
  | { readonly _tag: "Connecting" }
  | { readonly _tag: "Opened"; readonly socket: number }
  | { readonly _tag: "OpenFailed"; readonly message: string }
  | { readonly _tag: "Frame"; readonly frame: Down }
  | { readonly _tag: "Pong" }
  | { readonly _tag: "HeartbeatLost" }
  | {
      readonly _tag: "Closed";
      readonly code: number;
      readonly reason: string;
    }
  | {
      readonly _tag: "Sent";
      readonly deliveryId: DeliveryId;
      readonly outcome: Outcome["outcome"];
      readonly connected: boolean;
    }
  | { readonly _tag: "Stopped"; readonly reason: string }
);
type EventBody = ListenerEvent extends infer E
  ? E extends ListenerEvent
    ? Omit<E, "at">
    : never
  : never;

/** What a scenario can look at while the listener runs. */
export interface ListenerHandle {
  /** The Bun `WebSocket` of the current or last connection. */
  raw: Socket.WebSocketLike | undefined;
  /** How many WebSocket objects have been made: one per connection attempt. */
  sockets: number;
  connected: boolean;
  /** Sends a frame on the current connection, once it is welcomed. */
  send: ((frame: Up) => Effect.Effect<void>) | undefined;
  /** Outcomes sent (or waiting to be sent) and never `Settled`. */
  readonly unsettled: Map<DeliveryId, Outcome>;
}

class HeartbeatLost extends Schema.TaggedError<HeartbeatLost>()(
  "HeartbeatLost",
  {},
) {}

/** How a connection that was welcomed came to an end. */
type Ended =
  | { readonly _tag: "Stop"; readonly reason: string }
  | { readonly _tag: "Again"; readonly at: "once" | "backoff" };

/** A connection that ended before it was welcomed: try again, backing off. */
class NotWelcomed extends Schema.TaggedError<NotWelcomed>()("NotWelcomed", {
  message: Schema.String,
}) {}

const encodeUp = Schema.encodeSync(UpFrame);
const decodeDown = Schema.decodeUnknownOption(DownFrame);

/** The text a refused or failed open gives, as far as the client can tell. */
const openFailure = (error: Socket.SocketError): string => {
  const reason = error.reason;
  if (reason._tag === "SocketOpenError") {
    const cause: unknown = reason.cause;
    const message =
      cause instanceof Error
        ? cause.message
        : typeof cause === "object" && cause !== null && "message" in cause
          ? String(cause.message)
          : String(cause);
    return `${reason.kind}: ${message}`;
  }
  return error.message;
};

/** One request to the local app, classified as an attempt's outcome. */
const send = (job: DispatchJob) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.make(job.method as "POST")(job.url).pipe(
      HttpClientRequest.setHeaders(job.headers),
      HttpClientRequest.bodyUint8Array(
        job.body,
        job.headers["content-type"] ?? "application/octet-stream",
      ),
    );
    return yield* http.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.as(
          response.arrayBuffer,
          new Responded({ status: response.status }),
        ),
      ),
      Effect.catch((error) =>
        Effect.succeed(new Unreachable({ reason: error.message })),
      ),
      Effect.timeoutOrElse({
        duration: Duration.seconds(job.timeoutSeconds),
        orElse: () =>
          Effect.succeed(
            new TimedOut({ afterMillis: job.timeoutSeconds * 1000 }),
          ),
      }),
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Runs the listener until it is told to stop (`Superseded`, close 4001 or
 * 4002), and returns why it stopped. Interrupting it closes its socket.
 */
export const run = (
  options: ListenerOptions,
  handle: ListenerHandle,
  onEvent: (event: ListenerEvent) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const emit = (event: EventBody) =>
      Effect.flatMap(Clock.currentTimeMillis, (at) =>
        onEvent({ ...event, at }),
      );
    // Jobs run here, so a dropped connection does not cancel them.
    const jobs = yield* Effect.scope;

    // A Bun `WebSocket` constructor that remembers what it made.
    const constructor = Layer.effect(
      Socket.WebSocketConstructor,
      Effect.map(Socket.WebSocketConstructor, (make) => {
        const remembering: Socket.WebSocketConstructor["Service"] = (
          url,
          constructorOptions,
        ) => {
          const raw = make(url, constructorOptions);
          handle.raw = raw;
          handle.sockets++;
          return raw;
        };
        return remembering;
      }),
    ).pipe(Layer.provide(BunSocket.layerWebSocketConstructor));

    const query = new URLSearchParams({
      protocol: "1",
      listener: options.listenerId,
      machine: options.machine,
    });
    const url = `${options.url}?${query}`;
    const headers =
      options.token === undefined
        ? undefined
        : { authorization: `Bearer ${options.token}` };

    // Per connection; written only by this fiber and the jobs it forks.
    let write: ((frame: Up) => Effect.Effect<void>) | undefined;
    let takePending = false;
    let jobsRunning = 0;

    const take = Effect.suspend(() => {
      if (write === undefined || takePending || jobsRunning > 0) {
        return Effect.void;
      }
      takePending = true;
      return write(new Take({}));
    });

    const runJob = (job: DispatchJob) =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const outcome = yield* send(job);
        const durationMillis = (yield* Clock.currentTimeMillis) - started;
        const report = new Outcome({
          deliveryId: job.deliveryId,
          durationMillis,
          outcome,
        });
        handle.unsettled.set(job.deliveryId, report);
        jobsRunning--;
        const current = write;
        yield* emit({
          _tag: "Sent",
          deliveryId: job.deliveryId,
          outcome,
          connected: current !== undefined,
        });
        if (current !== undefined) yield* current(report);
      });

    const connection = Effect.gen(function* () {
      yield* emit({ _tag: "Connecting" });
      const socket = yield* Socket.makeWebSocket(url, {
        headers,
        openTimeout: Duration.millis(options.openTimeoutMillis),
      }).pipe(Effect.provide(constructor));
      const pull = yield* Socket.readerString(socket).pipe(
        Effect.mapError(
          (error) => new NotWelcomed({ message: openFailure(error) }),
        ),
        Effect.tapError((error) =>
          emit({ _tag: "OpenFailed", message: error.message }),
        ),
      );
      const writer = yield* socket.writer;
      handle.connected = true;
      yield* emit({ _tag: "Opened", socket: handle.sockets });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          handle.connected = false;
          write = undefined;
          handle.send = undefined;
        }),
      );
      takePending = false;
      let welcomed = false;
      let superseded: string | undefined;
      let awaitingPong: Deferred.Deferred<void> | undefined;

      const writeFrame = (frame: Up) =>
        writer.write(encodeUp(frame)).pipe(Effect.ignore);

      const handleText = (text: string) =>
        Effect.gen(function* () {
          if (text === pong) {
            if (awaitingPong !== undefined) {
              yield* Deferred.succeed(awaitingPong, undefined);
            }
            yield* emit({ _tag: "Pong" });
            return;
          }
          const decoded = decodeDown(text);
          if (Option.isNone(decoded)) return;
          const frame = decoded.value;
          yield* emit({ _tag: "Frame", frame });
          switch (frame._tag) {
            case "Welcome":
              welcomed = true;
              write = writeFrame;
              handle.send = writeFrame;
              for (const report of handle.unsettled.values()) {
                yield* writeFrame(report);
              }
              yield* take;
              return;
            case "Waiting":
              yield* take;
              return;
            case "Nothing":
              takePending = false;
              return;
            case "Job":
              takePending = false;
              jobsRunning++;
              yield* Effect.forkIn(runJob(frame.job), jobs);
              return;
            case "Settled":
              handle.unsettled.delete(frame.deliveryId);
              yield* take;
              return;
            case "Superseded":
              superseded = frame.machine;
              return;
          }
        });

      const reading = Effect.gen(function* () {
        while (true) {
          for (const text of yield* pull) yield* handleText(text);
        }
      });

      const heartbeat =
        options.heartbeatMillis <= 0
          ? Effect.never
          : Effect.gen(function* () {
              while (true) {
                yield* Effect.sleep(Duration.millis(options.heartbeatMillis));
                const answered = yield* Deferred.make<void>();
                awaitingPong = answered;
                yield* writer.write(ping).pipe(Effect.ignore);
                yield* Deferred.await(answered).pipe(
                  Effect.timeoutOrElse({
                    duration: Duration.millis(options.pongTimeoutMillis),
                    orElse: () =>
                      Effect.andThen(
                        emit({ _tag: "HeartbeatLost" }),
                        Effect.fail(new HeartbeatLost()),
                      ),
                  }),
                );
              }
            });

      const ended: Ended = yield* Effect.raceFirst(reading, heartbeat).pipe(
        Effect.as({ _tag: "Again", at: "backoff" } as Ended),
        Effect.catch((error) =>
          Effect.gen(function* (): Generator<
            Effect.Effect<void>,
            Ended,
            unknown
          > {
            if (error._tag === "HeartbeatLost") {
              return { _tag: "Again", at: "backoff" };
            }
            const reason = error.reason;
            const code =
              reason._tag === "SocketCloseError" ? reason.code : 1006;
            const closeReason =
              reason._tag === "SocketCloseError"
                ? (reason.closeReason ?? "")
                : reason.message;
            yield* emit({ _tag: "Closed", code, reason: closeReason });
            if (code === CloseCode.superseded || superseded !== undefined) {
              return {
                _tag: "Stop",
                reason: `superseded by ${superseded ?? "another machine"}`,
              };
            }
            if (code === CloseCode.unsupported) {
              return { _tag: "Stop", reason: "update dh" };
            }
            return {
              _tag: "Again",
              at: code === CloseCode.aged ? "once" : "backoff",
            };
          }),
        ),
      );
      if (!welcomed && ended._tag === "Again") {
        return yield* new NotWelcomed({ message: "closed before Welcome" });
      }
      return ended;
    }).pipe(Effect.scoped);

    const backoff = Schedule.min([
      Schedule.exponential(Duration.millis(options.backoffBaseMillis)),
      Schedule.spaced(Duration.millis(options.backoffMaxMillis)),
    ]).pipe(Schedule.jittered);

    while (true) {
      // A fresh schedule each time round: the wait starts over once a
      // connection has been welcomed.
      const ended = yield* Effect.retry(connection, { schedule: backoff });
      if (ended._tag === "Stop") {
        yield* emit({ _tag: "Stopped", reason: ended.reason });
        return ended.reason;
      }
      if (ended.at === "backoff") {
        const jitter = yield* Random.nextBetween(0.8, 1.2);
        yield* Effect.sleep(
          Duration.millis(options.backoffBaseMillis * jitter),
        );
      }
    }
  }).pipe(
    Effect.scoped,
    Effect.onExit((exit) =>
      Effect.sync(() => {
        handle.connected = false;
        if (exit._tag === "Failure" && !Cause.hasInterruptsOnly(exit.cause)) {
          handle.raw = undefined;
        }
      }),
    ),
  );

export const makeHandle = (): ListenerHandle => ({
  raw: undefined,
  send: undefined,
  sockets: 0,
  connected: false,
  unsettled: new Map(),
});
