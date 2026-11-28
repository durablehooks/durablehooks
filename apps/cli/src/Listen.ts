/**
 * `dh listen`'s connection: one WebSocket at a time to an environment's
 * object, through the API, held for as long as the command runs. What it
 * does on each frame and each close is decided in `ListenRules.ts`; this
 * module holds the socket, the heartbeat and the waits.
 *
 * - Before every connection it makes an ordinary call to the API (`check`),
 *   because a refused upgrade cannot be told apart from a network failure
 *   on Bun: a bad credential or a forbidden environment fails there, with
 *   the typed errors every command handles, and stops `dh listen`. The
 *   first check's every failure is the command's; later, a failure that may
 *   pass (nothing answered, a 503) is waited out like a dropped socket.
 * - The socket is opened with `BunSocket.layerWebSocketConstructor`, the
 *   one that sends headers, so the credential goes as a bearer token.
 * - It sends `ping` every `heartbeatSeconds` once welcomed, and drops the
 *   socket when no `pong` comes within `pongWithinSeconds`.
 * - Interrupting it (Ctrl-C) closes the socket with 1000.
 *
 * Its listener identifier is made by the caller, once per process.
 */
import type { ListenerId } from "@durablehooks/api/ListenerId";
import {
  DownFrame,
  type MachineName,
  ping,
  pong,
  pongWithinSeconds,
  protocolVersion,
} from "@durablehooks/api/Relay";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import {
  Deferred,
  Duration,
  Effect,
  Option,
  Predicate,
  Random,
  Redacted,
  Ref,
  Schema,
} from "effect";
import * as Socket from "effect/socket/Socket";
import * as ListenRules from "./ListenRules.ts";

/** What happened, for `dh listen` to tell its user. */
export type Event =
  | { readonly _tag: "Welcomed"; readonly again: boolean }
  | {
      readonly _tag: "Lost";
      readonly ending: ListenRules.Ending;
      readonly retryInMillis: number;
    };

export interface Options {
  /** The API's base URL, `http://` or `https://`. */
  readonly apiUrl: string;
  readonly environmentId: string;
  readonly token: Option.Option<Redacted.Redacted>;
  readonly listener: ListenerId;
  readonly machine: MachineName;
  readonly report: (event: Event) => Effect.Effect<void>;
}

const decodeDown = Schema.decodeUnknownOption(DownFrame);

/** The relay's address: the API's, as `ws://` or `wss://`, with the query. */
export const relayUrl = (
  options: Pick<Options, "apiUrl" | "environmentId" | "listener" | "machine">,
): string => {
  const url = new URL(
    `/v1/environments/${encodeURIComponent(options.environmentId)}/relay`,
    options.apiUrl.replace(/^http/, "ws"),
  );
  url.search = new URLSearchParams({
    protocol: protocolVersion,
    listener: options.listener,
    machine: options.machine,
  }).toString();
  return url.toString();
};

/** Errors from the check that may pass if it is asked again later. */
const isPassing = (error: unknown): boolean =>
  Predicate.isTagged(error, "ServiceUnavailable") ||
  (Predicate.isTagged(error, "HttpClientError") &&
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "TransportError"));

/** The text an open that failed gives, as far as the client can tell. */
const openFailure = (error: Socket.SocketError): string => {
  const reason = error.reason;
  if (reason._tag === "SocketOpenError") {
    const cause: unknown = reason.cause;
    return Predicate.hasProperty(cause, "message")
      ? String(cause.message)
      : "the connection could not be opened";
  }
  return error.message;
};

class Silent extends Schema.TaggedError<Silent>()("Silent", {}) {}

/** One connection, from opening it to how it ended. */
const connectOnce = (options: Options, welcomedBefore: boolean) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(relayUrl(options), {
      headers: Option.match(options.token, {
        onNone: () => undefined,
        onSome: (token) => ({
          authorization: `Bearer ${Redacted.value(token)}`,
        }),
      }),
      openTimeout: Duration.seconds(10),
    });
    const connection = yield* Ref.make(ListenRules.fresh);
    const opened = yield* Socket.readerString(socket).pipe(Effect.result);
    if (opened._tag === "Failure") {
      return {
        connection: ListenRules.fresh,
        ending: {
          _tag: "NotOpened",
          why: openFailure(opened.failure),
        } satisfies ListenRules.Ending,
      };
    }
    const pull = opened.success;
    const writer = yield* socket.writer;
    const write = (text: string) => writer.write(text).pipe(Effect.ignore);
    const welcomed = yield* Deferred.make<number>();
    let answered: Deferred.Deferred<void> | undefined;

    const handle = (text: string) =>
      Effect.gen(function* () {
        if (text === pong) {
          if (answered !== undefined) yield* Deferred.succeed(answered, void 0);
          return;
        }
        const frame = decodeDown(text);
        if (Option.isNone(frame)) return;
        const [next, step] = ListenRules.onFrame(
          yield* Ref.get(connection),
          frame.value,
        );
        yield* Ref.set(connection, next);
        switch (step._tag) {
          case "Welcomed":
            yield* Deferred.succeed(welcomed, step.heartbeatSeconds);
            yield* options.report({ _tag: "Welcomed", again: welcomedBefore });
            return;
          case "Superseded":
            return;
          case "Deliveries":
            // The next slice: `Waiting` and `Settled` send `Take`, `Job`
            // is sent to the machine's app and answered with `Outcome`.
            return;
        }
      });

    const reading = Effect.gen(function* () {
      while (true) {
        for (const text of yield* pull) yield* handle(text);
      }
    });

    const heartbeat = Effect.gen(function* () {
      const seconds = yield* Deferred.await(welcomed);
      while (true) {
        yield* Effect.sleep(Duration.seconds(seconds));
        const pongCame = yield* Deferred.make<void>();
        answered = pongCame;
        yield* write(ping);
        yield* Deferred.await(pongCame).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(pongWithinSeconds),
            orElse: () => Effect.fail(new Silent()),
          }),
        );
      }
    });

    const ending = yield* Effect.raceFirst(reading, heartbeat).pipe(
      Effect.as<ListenRules.Ending>({ _tag: "Silent" }),
      Effect.catch((error): Effect.Effect<ListenRules.Ending> =>
        Effect.succeed(
          error._tag === "Silent"
            ? { _tag: "Silent" }
            : error.reason._tag === "SocketCloseError"
              ? {
                  _tag: "Closed",
                  code: error.reason.code,
                  reason: error.reason.closeReason ?? "",
                }
              : { _tag: "Closed", code: 1006, reason: error.message },
        ),
      ),
    );
    return { connection: yield* Ref.get(connection), ending };
  }).pipe(Effect.scoped, Effect.provide(BunSocket.layerWebSocketConstructor));

/**
 * Listens until the relay says to stop, and returns why. `check` is the
 * ordinary API call made before each connection.
 */
export const run = <E, R>(options: Options, check: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    yield* check;
    let failures = 0;
    let welcomedBefore = false;
    while (true) {
      const { connection, ending } = yield* connectOnce(
        options,
        welcomedBefore,
      );
      if (connection.welcomed) {
        welcomedBefore = true;
        failures = 0;
      }
      const next = ListenRules.after(connection, ending);
      if (next._tag === "Stop") {
        return next.stop;
      }
      if (next.at === "backoff") {
        const wait = ListenRules.backoffMillis(failures, yield* Random.next);
        failures++;
        yield* options.report({ _tag: "Lost", ending, retryInMillis: wait });
        yield* Effect.sleep(Duration.millis(wait));
      }
      // Asked again before every connection, so access is checked again;
      // what may pass is waited out like a dropped socket.
      let checked = false;
      while (!checked) {
        const result = yield* Effect.result(check);
        if (result._tag === "Success") {
          checked = true;
        } else if (isPassing(result.failure)) {
          const wait = ListenRules.backoffMillis(failures, yield* Random.next);
          failures++;
          yield* options.report({
            _tag: "Lost",
            ending: { _tag: "NotOpened", why: "the API did not answer" },
            retryInMillis: wait,
          });
          yield* Effect.sleep(Duration.millis(wait));
        } else {
          return yield* Effect.fail(result.failure);
        }
      }
    }
  });
