/**
 * `dh listen`'s connection: one WebSocket at a time to an environment's
 * object, through the API, held for as long as the command runs. What it
 * does on each frame and each close is decided in `ListenRules.ts`; the
 * socket, the heartbeat, the check before each connection and the waits
 * are `RelaySocket.ts`, shared with `dh tail`. The heartbeat starts once
 * welcomed.
 *
 * - Deliveries are taken, sent and reported as `ListenRules.onDelivery`
 *   says; this module only performs it. A delivery is sent with the
 *   dispatcher's own sender (`HttpSender`), so an outcome is classified
 *   exactly as the cloud's would be, and only where `SendTo` allows.
 * - A request runs in the command's scope, not the connection's: a dropped
 *   socket does not cancel it, and its `Outcome` goes on the next
 *   connection. However it ends, it is reported: a defect in sending is an
 *   `Unreachable` outcome, so a request that broke never holds a place in
 *   hand for good.
 * - An outcome's reason never carries more of a URL than `ShownUrl.shown`
 *   prints: an HTTP client's error names the request it made, query and
 *   all, and the reason goes to stdout, `--json` and the environment.
 *
 * Its listener identifier is made by the caller, once per process.
 */
import type { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import {
  DownFrame,
  Outcome,
  protocolVersion,
  UpFrame,
} from "@durablehooks/api/Relay";
import type { MachineName } from "@durablehooks/delivery/domain/MachineName";
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Unreachable } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as HttpSender from "@durablehooks/http/HttpSender";
import {
  Cause,
  Effect,
  Option,
  Predicate,
  type Redacted,
  Ref,
  Schema,
} from "effect";
import { HttpClient } from "effect/http";
import * as ListenRules from "./ListenRules.ts";
import * as ListenSigning from "./ListenSigning.ts";
import * as RelayRules from "./RelayRules.ts";
import * as RelaySocket from "./RelaySocket.ts";
import * as SendTo from "./SendTo.ts";
import * as ShownUrl from "./ShownUrl.ts";

/** What happened, for `dh listen` to tell its user. */
export type Event =
  | { readonly _tag: "Welcomed"; readonly again: boolean }
  | {
      readonly _tag: "Lost";
      readonly ending: RelayRules.Ending;
      readonly retryInMillis: number;
    }
  | { readonly _tag: "Ignored"; readonly deliveryId: DeliveryId }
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
): string =>
  RelayRules.relayUrl(options.apiUrl, options.environmentId, {
    protocol: protocolVersion,
    listener: options.listener,
    machine: options.machine,
  });

/** One connection, from opening it to how it ended. */
const connectOnce = (options: Options, welcomedBefore: boolean, desk: Desk) =>
  Effect.gen(function* () {
    const connection = yield* Ref.make(ListenRules.fresh);

    const handle = (text: string, session: RelaySocket.Session) =>
      Effect.gen(function* () {
        const frame = decodeDown(text);
        if (Option.isNone(frame)) return;
        const [next, step] = ListenRules.onFrame(
          yield* Ref.get(connection),
          frame.value,
        );
        yield* Ref.set(connection, next);
        switch (step._tag) {
          case "Welcomed":
            yield* session.beat(step.heartbeatSeconds);
            yield* options.report({ _tag: "Welcomed", again: welcomedBefore });
            yield* Ref.set(desk.writer, Option.some(session.write));
            return yield* desk.perform({ _tag: "Connected" });
          case "Superseded":
            return;
          case "Deliveries":
            return yield* desk.perform({ _tag: "Frame", frame: step.frame });
        }
      });

    const ending = yield* RelaySocket.hold(
      relayUrl(options),
      options.token,
      handle,
    ).pipe(
      // However the connection ends, nothing more is written on it, and the
      // takes it carried are gone with it.
      Effect.ensuring(
        Ref.set(desk.writer, Option.none()).pipe(
          Effect.andThen(desk.perform({ _tag: "Disconnected" })),
        ),
      ),
    );
    const last = yield* Ref.get(connection);
    return {
      answered: last.welcomed,
      ending,
      next: ListenRules.after(last, ending),
    } satisfies RelaySocket.Connected<ListenRules.Stop>;
  });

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
    ...(job.claimId === undefined ? {} : { claimId: job.claimId }),
    durationMillis: sent.durationMillis,
    outcome:
      sent.outcome._tag === "Unreachable"
        ? new Unreachable({ reason: ShownUrl.scrubbed(sent.outcome.reason) })
        : sent.outcome,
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
              ...(job.claimId === undefined ? {} : { claimId: job.claimId }),
              durationMillis: 0,
              outcome: new Unreachable({
                reason: ShownUrl.scrubbed(
                  `dh could not make the request: ${whyBroken(cause)}`,
                ),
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
                    report: {
                      outcome,
                      url: action.job.url,
                      verified: ListenSigning.verifiedOf(action.job.headers),
                    },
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
            case "Ignored":
              yield* options.report(action);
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

    let welcomedBefore = false;
    return yield* RelaySocket.keep({
      connect: Effect.suspend(() =>
        connectOnce(options, welcomedBefore, desk),
      ).pipe(
        Effect.tap(({ answered }) =>
          Effect.sync(() => {
            welcomedBefore ||= answered;
          }),
        ),
      ),
      check,
      lost: (ending, retryInMillis) =>
        options.report({ _tag: "Lost", ending, retryInMillis }),
    });
  }).pipe(Effect.scoped);
