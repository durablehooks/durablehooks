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
 * - Deliveries are taken, sent and reported as `ListenRules.onDelivery`
 *   says; this module only performs it. A delivery is sent with the
 *   dispatcher's own sender (`HttpSender`), so an outcome is classified
 *   exactly as the cloud's would be, and only where `SendTo` allows.
 * - A request runs in the command's scope, not the connection's: a dropped
 *   socket does not cancel it, and its `Outcome` goes on the next
 *   connection. However it ends, it is reported: a defect in sending is an
 *   `Unreachable` outcome, so a request that broke never holds a place in
 *   hand for good.
 *
 * Its listener identifier is made by the caller, once per process.
 */
import type { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import {
  DownFrame,
  Outcome,
  ping,
  pong,
  pongWithinSeconds,
  protocolVersion,
  UpFrame,
} from "@durablehooks/api/Relay";
import type { MachineName } from "@durablehooks/delivery/domain/MachineName";
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Unreachable } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as HttpSender from "@durablehooks/http/HttpSender";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import {
  Cause,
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
import { HttpClient } from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as ListenRules from "./ListenRules.ts";
import * as SendTo from "./SendTo.ts";

/** What happened, for `dh listen` to tell its user. */
export type Event =
  | { readonly _tag: "Welcomed"; readonly again: boolean }
  | {
      readonly _tag: "Lost";
      readonly ending: ListenRules.Ending;
      readonly retryInMillis: number;
    }
  /** The environment recorded what came of sending a delivery. */
  | {
      readonly _tag: "Settled";
      readonly report: ListenRules.Report;
      readonly status: DeliveryStatus;
    }
  /** The environment does not have a delivery this machine reported. */
  | { readonly _tag: "Forgotten"; readonly deliveryId: DeliveryId };

export interface Options {
  /** The API's base URL, `http://` or `https://`. */
  readonly apiUrl: string;
  readonly environmentId: string;
  readonly token: Option.Option<Redacted.Redacted>;
  readonly listener: ListenerId;
  readonly machine: MachineName;
  /** Hosts besides this machine that deliveries may be sent to. */
  readonly allowHosts: ReadonlyArray<string>;
  readonly report: (event: Event) => Effect.Effect<void>;
}

const decodeDown = Schema.decodeUnknownOption(DownFrame);
const encodeUp = Schema.encodeSync(UpFrame);

/**
 * The deliveries in hand, shared by every connection of one `dh listen`:
 * what the rules know, and how to write on the connection that is up.
 */
interface Desk {
  /** Tells the rules what happened, and does what they say. */
  readonly perform: (event: ListenRules.DeliveryEvent) => Effect.Effect<void>;
  /** How to write on the connection that is up, if one is. */
  readonly writer: Ref.Ref<
    Option.Option<(text: string) => Effect.Effect<void>>
  >;
}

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
const connectOnce = (options: Options, welcomedBefore: boolean, desk: Desk) =>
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
    // However the connection ends, nothing more is written on it, and the
    // takes it carried are gone with it.
    yield* Effect.addFinalizer(() =>
      Ref.set(desk.writer, Option.none()).pipe(
        Effect.andThen(desk.perform({ _tag: "Disconnected" })),
      ),
    );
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
            yield* Ref.set(desk.writer, Option.some(write));
            return yield* desk.perform({ _tag: "Connected" });
          case "Superseded":
            return;
          case "Deliveries":
            return yield* desk.perform({ _tag: "Frame", frame: step.frame });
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
 * Makes one delivery's request, where `SendTo` allows, as the dispatcher
 * makes it. A refused one is not sent: it is reported as `Unreachable`,
 * having taken no time.
 */
const send = Effect.fnUntraced(function* (
  job: DispatchJob,
  allowHosts: ReadonlyArray<string>,
) {
  const refused = SendTo.refusal(job.url, allowHosts);
  const sent = Option.isSome(refused)
    ? { durationMillis: 0, outcome: new Unreachable({ reason: refused.value }) }
    : yield* HttpSender.send(job);
  return new Outcome({
    deliveryId: job.deliveryId,
    durationMillis: sent.durationMillis,
    outcome: sent.outcome,
  });
});

/** What broke, in a line: the error's message, else the thing itself. */
const whyBroken = (cause: Cause.Cause<unknown>): string => {
  const squashed = Cause.squash(cause);
  return Predicate.hasProperty(squashed, "message")
    ? String(squashed.message)
    : String(squashed);
};

/**
 * `send`, with a defect in it reported as the request not having been made:
 * the outcome is still sent, so the delivery is settled rather than offered
 * again for ever, and the place it held in hand is given back. Only being
 * interrupted (the command stopping) ends it without an outcome.
 */
const sendOrReport = (
  job: DispatchJob,
  allowHosts: ReadonlyArray<string>,
): Effect.Effect<Outcome, never, HttpClient.HttpClient> =>
  send(job, allowHosts).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.succeed(
            new Outcome({
              deliveryId: job.deliveryId,
              durationMillis: 0,
              outcome: new Unreachable({
                reason: `dh could not make the request: ${whyBroken(cause)}`,
              }),
            }),
          ),
    ),
  );

/**
 * Listens until the relay says to stop, and returns why. `check` is the
 * ordinary API call made before each connection.
 *
 * Requests run in this effect's own scope, so they outlive a connection
 * and not the command. Interrupted (Ctrl-C, or the relay saying stop), a
 * request in flight is simply dropped: its claim lapses after 90 seconds
 * and the environment offers the delivery again.
 */
export const run = <E, R>(options: Options, check: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const requests = yield* Effect.scope;
    const http = yield* HttpClient.HttpClient;
    const hands = yield* Ref.make(ListenRules.empty);
    const writer = yield* Ref.make<
      Option.Option<(text: string) => Effect.Effect<void>>
    >(Option.none());

    const perform = (event: ListenRules.DeliveryEvent): Effect.Effect<void> =>
      Effect.gen(function* () {
        const actions = yield* Ref.modify(hands, (current) => {
          const [next, todo] = ListenRules.onDelivery(current, event);
          return [todo, next];
        });
        for (const action of actions) {
          switch (action._tag) {
            case "Send": {
              const write = yield* Ref.get(writer);
              if (Option.isSome(write)) {
                yield* write.value(encodeUp(action.frame));
              }
              break;
            }
            case "Run":
              yield* sendOrReport(action.job, options.allowHosts).pipe(
                Effect.flatMap((outcome) =>
                  perform({
                    _tag: "Finished",
                    report: { outcome, url: action.job.url },
                  }),
                ),
                Effect.provideService(HttpClient.HttpClient, http),
                Effect.forkIn(requests),
              );
              break;
            case "Settled":
              yield* options.report({
                _tag: "Settled",
                report: action.report,
                status: action.status,
              });
              break;
            case "Forgotten":
              yield* options.report({
                _tag: "Forgotten",
                deliveryId: action.deliveryId,
              });
              break;
          }
        }
      });
    const desk: Desk = { perform, writer };

    yield* check;
    let failures = 0;
    let welcomedBefore = false;
    while (true) {
      const { connection, ending } = yield* connectOnce(
        options,
        welcomedBefore,
        desk,
      );
      if (connection.welcomed) {
        welcomedBefore = true;
      }
      failures = ListenRules.failuresAfter(failures, connection);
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
        } else if (ListenRules.isPassing(result.failure)) {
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
  }).pipe(Effect.scoped);
