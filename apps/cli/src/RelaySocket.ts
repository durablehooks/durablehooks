/**
 * Holding a relay socket, for `dh listen` and `dh tail` alike: one
 * connection (`hold`), and the loop that connects again for as long as the
 * command runs (`keep`). What a frame or a close means is each command's
 * (`ListenRules.ts`, `TailRules.ts`, `RelayRules.ts`); this module only
 * opens, beats and waits.
 *
 * - The socket is opened with the `Socket.WebSocketConstructor` the entry
 *   point provides for the runtime it is on (`main.ts`): Bun's and Node's
 *   both send headers, so the credential goes as a bearer token.
 * - Once the command has read the first frame, it starts the heartbeat at
 *   the pace the frame says: `ping` every `heartbeatSeconds`, and the
 *   socket dropped as dead when no `pong` comes within `pongWithinSeconds`.
 * - Before every connection it makes an ordinary call to the API (`check`),
 *   because a WebSocket's refused upgrade cannot be told apart from a
 *   network failure, on Bun or on Node: a bad credential or a forbidden
 *   environment fails there, with the typed errors every command handles,
 *   and stops the command. The
 *   first check's every failure is the command's; later, a failure that may
 *   pass (nothing answered, a 503) is waited out like a dropped socket.
 * - Interrupting it (Ctrl-C) closes the socket with 1000.
 */
import { ping, pong, pongWithinSeconds } from "@durablehooks/api/Relay";
import {
  Deferred,
  Duration,
  Effect,
  Option,
  Predicate,
  Random,
  Redacted,
  Schema,
} from "effect";
import * as Socket from "effect/socket/Socket";
import * as RelayRules from "./RelayRules.ts";

/** The connection that is up, as the command's frame handler sees it. */
export interface Session {
  /** Writes a text on this connection; nothing if it has gone. */
  readonly write: (text: string) => Effect.Effect<void>;
  /** Starts the heartbeat at this pace. Only the first call counts. */
  readonly beat: (heartbeatSeconds: number) => Effect.Effect<void>;
}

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

/**
 * One connection to `url`, from opening it to how it ended. `handle` is
 * given every text but `pong`, in order, one at a time.
 */
export const hold = <R>(
  url: string,
  token: Option.Option<Redacted.Redacted>,
  handle: (text: string, session: Session) => Effect.Effect<void, never, R>,
): Effect.Effect<RelayRules.Ending, never, R | Socket.WebSocketConstructor> =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(url, {
      headers: Option.match(token, {
        onNone: () => undefined,
        onSome: (value) => ({
          authorization: `Bearer ${Redacted.value(value)}`,
        }),
      }),
      openTimeout: Duration.seconds(10),
    });
    const opened = yield* Socket.readerString(socket).pipe(Effect.result);
    if (opened._tag === "Failure") {
      return {
        _tag: "NotOpened",
        why: openFailure(opened.failure),
      } satisfies RelayRules.Ending;
    }
    const pull = opened.success;
    const writer = yield* socket.writer;
    const pace = yield* Deferred.make<number>();
    let answered: Deferred.Deferred<void> | undefined;
    const session: Session = {
      write: (text) => writer.write(text).pipe(Effect.ignore),
      beat: (seconds) => Deferred.succeed(pace, seconds).pipe(Effect.asVoid),
    };

    const reading = Effect.gen(function* () {
      while (true) {
        for (const text of yield* pull) {
          if (text === pong) {
            if (answered !== undefined) {
              yield* Deferred.succeed(answered, void 0);
            }
          } else {
            yield* handle(text, session);
          }
        }
      }
    });

    const heartbeat = Effect.gen(function* () {
      const seconds = yield* Deferred.await(pace);
      while (true) {
        yield* Effect.sleep(Duration.seconds(seconds));
        const pongCame = yield* Deferred.make<void>();
        answered = pongCame;
        yield* session.write(ping);
        yield* Deferred.await(pongCame).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(pongWithinSeconds),
            orElse: () => Effect.fail(new Silent()),
          }),
        );
      }
    });

    return yield* Effect.raceFirst(reading, heartbeat).pipe(
      Effect.as<RelayRules.Ending>({ _tag: "Silent" }),
      Effect.catch((error): Effect.Effect<RelayRules.Ending> =>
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
  }).pipe(Effect.scoped);

/** How one connection went, as `keep` needs to know it. */
export interface Connected<Stop> {
  /** The relay answered it with its first frame. */
  readonly answered: boolean;
  readonly ending: RelayRules.Ending;
  /** What the command's rules say to do now. */
  readonly next: RelayRules.Next<Stop>;
}

/**
 * Connects again and again until the rules say to stop, and returns why.
 * `check` is the ordinary API call made before each connection; `lost` is
 * told each wait before it is waited.
 */
export const keep = <Stop, E, R, E2, R2>(options: {
  readonly connect: Effect.Effect<Connected<Stop>, E2, R2>;
  readonly check: Effect.Effect<void, E, R>;
  readonly lost: (
    ending: RelayRules.Ending,
    retryInMillis: number,
  ) => Effect.Effect<void>;
}): Effect.Effect<Stop, E | E2, R | R2> =>
  Effect.gen(function* () {
    yield* options.check;
    let failures = 0;
    while (true) {
      const { answered, ending, next } = yield* options.connect;
      failures = RelayRules.failuresAfter(failures, answered);
      if (next._tag === "Stop") {
        return next.stop;
      }
      if (next.at === "backoff") {
        const wait = RelayRules.backoffMillis(failures, yield* Random.next);
        failures++;
        yield* options.lost(ending, wait);
        yield* Effect.sleep(Duration.millis(wait));
      }
      // Asked again before every connection, so access is checked again;
      // what may pass is waited out like a dropped socket.
      let checked = false;
      while (!checked) {
        const result = yield* Effect.result(options.check);
        if (result._tag === "Success") {
          checked = true;
        } else if (RelayRules.isPassing(result.failure)) {
          const wait = RelayRules.backoffMillis(failures, yield* Random.next);
          failures++;
          yield* options.lost(
            { _tag: "NotOpened", why: "the API did not answer" },
            wait,
          );
          yield* Effect.sleep(Duration.millis(wait));
        } else {
          return yield* Effect.fail(result.failure);
        }
      }
    }
  });
