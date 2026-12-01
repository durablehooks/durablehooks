/**
 * An in-memory model of the service, for driving Acme's whole loop with a
 * `TestClock`: it accepts a webhook, makes a delivery per connection of
 * its source, calls Acme's receivers as attempts with the three headers,
 * retries on the waits it is given, replays when asked, and answers the
 * API's reads, as the documentation says the service does.
 *
 * And it can fall short, as the real one might: drop an attempt (never
 * make it), delay one, or change the body on the way. The tests check that
 * each makes the matching event wrong, with the right finding.
 */
import { Effect, Layer, Ref, Scope } from "effect";
import * as Receiver from "../src/application/Receiver.ts";
import {
  type Ingested,
  Service,
  ServiceError,
} from "../src/application/Service.ts";
import { RoutingDocument } from "../src/domain/Routing.ts";
import { SaidAttempt, SaidDelivery } from "../src/domain/Said.ts";
import { defaultTimeoutSeconds } from "../src/domain/Scenario.ts";
import type { Webhook } from "../src/domain/Webhook.ts";

export interface Faults {
  /** Attempt `n` of a delivery to this destination is never made. */
  readonly drop?: (destination: string, attempt: number) => boolean;
  /** Attempt `n` is made this many seconds later than it should be. */
  readonly delaySeconds?: (destination: string, attempt: number) => number;
  /** Attempt `n` carries a body with one byte changed. */
  readonly corrupt?: (destination: string, attempt: number) => boolean;
  /**
   * After an attempt that succeeded, one more is made this many seconds
   * later, as a service that forgot it had delivered would; `undefined`
   * for none.
   */
  readonly againAfterSeconds?: (destination: string) => number | undefined;
  /**
   * A replay goes unanswered: the service `made` it and its answer was
   * lost, or it was `not made` at all. Either way Acme hears nothing.
   */
  readonly replayUnanswered?: "made" | "not made";
  /**
   * A replay is answered 503, as the API answers when its call to the
   * environment was lost: the service `made` it or did `not make` it.
   */
  readonly replayUnavailable?: "made" | "not made";
  /** The status `replayUnavailable` answers with, if not 503: a 304, say. */
  readonly replayStatus?: number;
  /**
   * Ingest gives no answer at all (the connection ends first): it `stored`
   * the webhook and delivers it, or `not stored`, an outage.
   */
  readonly ingestUnanswered?: "stored" | "not stored";
  /**
   * Whether the service can be reached now: while this says no, ingest
   * and the API answer nothing at all, and ingest stores nothing.
   */
  readonly unreachable?: () => boolean;
  /** The API answers a read of the routing with a 503. */
  readonly routingUnavailable?: boolean;
}

interface Delivery {
  readonly id: string;
  readonly requestId: string;
  readonly destination: string;
  readonly status: "pending" | "delivered" | "failed";
  readonly attempts: ReadonlyArray<SaidAttempt>;
}

interface Request {
  readonly id: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** The hop's headers the service drops, as `ForwardedHeaders` does. */
const dropped = (name: string) =>
  name.startsWith("x-forwarded-") ||
  name.startsWith("cf-") ||
  ["host", "connection", "content-length"].includes(name);

/** The model, with what it was asked kept for a test to read. */
export class FakeService {
  static readonly layer = (options: {
    readonly waits: ReadonlyArray<number>;
    readonly faults?: Faults;
    /** Told of every webhook sent to ingest: each is a request of its own. */
    readonly onSend?: (url: string, webhook: Webhook) => void;
    /** Told of every replay asked for. */
    readonly onReplay?: (deliveryId: string) => void;
    /** Run after the API has read a request's deliveries, before it answers: to hold one. */
    readonly beforeRead?: () => Effect.Effect<void>;
    /** Told of every call made to the service, by method: each is a fetch. */
    readonly onCall?: (method: string) => void;
  }) =>
    Layer.effect(
      Service,
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const faults = options.faults ?? {};
        const routing = yield* Ref.make(
          new RoutingDocument({ destinations: {}, connections: [] }),
        );
        const requests = yield* Ref.make(new Map<string, Request>());
        const deliveries = yield* Ref.make(new Map<string, Delivery>());
        const counter = yield* Ref.make(0);
        // The receivers are called as Acme's routes would call them.
        const context = yield* Effect.context<Receiver.ReceiveServices>();

        const nextId = (prefix: string) =>
          Ref.modify(counter, (count) => [`${prefix}_${count + 1}`, count + 1]);

        const update = (id: string, change: (delivery: Delivery) => Delivery) =>
          Ref.update(deliveries, (all) => {
            const found = all.get(id);
            return found === undefined
              ? all
              : new Map([...all, [id, change(found)]]);
          });

        const receiverOf = (url: string) => url.split("/hooks/")[1] ?? "";

        /** Makes attempt `number` of a delivery, then whatever follows it. */
        const attempt = (
          deliveryId: string,
          number: number,
          retries: number,
          /** Whether `againAfterSeconds` may still make one more. */
          mayRepeat = true,
        ): Effect.Effect<void> =>
          Effect.gen(function* () {
            const delivery = (yield* Ref.get(deliveries)).get(deliveryId);
            if (delivery === undefined) {
              return;
            }
            if (faults.drop?.(delivery.destination, number) === true) {
              return;
            }
            const late =
              faults.delaySeconds?.(delivery.destination, number) ?? 0;
            if (late > 0) {
              yield* Effect.sleep(`${late} seconds`);
            }
            const document = yield* Ref.get(routing);
            const target = document.destinations[delivery.destination];
            const request = (yield* Ref.get(requests)).get(delivery.requestId);
            if (target === undefined || request === undefined) {
              return;
            }
            const timeout = target.timeoutSeconds ?? defaultTimeoutSeconds;
            const body = new Uint8Array(request.body);
            if (faults.corrupt?.(delivery.destination, number) === true) {
              body[0] = (body[0] ?? 0) ^ 0xff;
            }
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries(request.headers)) {
              if (!dropped(name)) {
                headers[name] = value;
              }
            }
            headers["x-durablehooks-request-id"] = request.id;
            headers["x-durablehooks-delivery-id"] = delivery.id;
            headers["x-durablehooks-attempt"] = String(number);
            const answer = yield* Receiver.receive({
              receiver: receiverOf(target.url),
              headers,
              body,
            }).pipe(Effect.provideContext(context), Effect.orDie);
            const timedOut = answer.delaySeconds >= timeout;
            yield* Effect.sleep(
              `${timedOut ? timeout : answer.delaySeconds} seconds`,
            );
            const succeeded =
              !timedOut && answer.status >= 200 && answer.status < 300;
            const recorded = timedOut
              ? new SaidAttempt({ number, outcome: "TimedOut", status: null })
              : new SaidAttempt({
                  number,
                  outcome: "Responded",
                  status: answer.status,
                });
            const wait = options.waits[retries];
            yield* update(deliveryId, (current) => ({
              ...current,
              attempts: [...current.attempts, recorded],
              status: succeeded
                ? "delivered"
                : wait === undefined
                  ? "failed"
                  : "pending",
            }));
            if (!succeeded && wait !== undefined) {
              // The wait, lengthened by a twentieth: inside its jitter.
              yield* Effect.sleep(`${Math.round(wait * 1050)} millis`);
              yield* attempt(deliveryId, number + 1, retries + 1);
            }
            const again =
              succeeded && mayRepeat
                ? faults.againAfterSeconds?.(delivery.destination)
                : undefined;
            if (again !== undefined) {
              yield* Effect.sleep(`${again} seconds`);
              yield* attempt(deliveryId, number + 1, retries, false);
            }
          });

        const start = (effect: Effect.Effect<void>) =>
          Effect.asVoid(Effect.forkIn(effect, scope));

        const send = (url: string, webhook: Webhook) =>
          Effect.gen(function* () {
            options.onSend?.(url, webhook);
            const silence: Ingested = {
              status: 0,
              error: "the connection closed before an answer",
              answer: null,
              requestId: null,
              deliveryIds: null,
            };
            if (
              faults.ingestUnanswered === "not stored" ||
              faults.unreachable?.() === true
            ) {
              return silence;
            }
            const source = url.split("/").pop() ?? "";
            const requestId = yield* nextId("req");
            yield* Ref.update(
              requests,
              (all) =>
                new Map([
                  ...all,
                  [
                    requestId,
                    {
                      id: requestId,
                      headers: webhook.headers,
                      body: webhook.body,
                    },
                  ],
                ]),
            );
            const document = yield* Ref.get(routing);
            const ids: Array<string> = [];
            for (const connection of document.connections) {
              if (connection.source !== source) {
                continue;
              }
              const id = yield* nextId("dlv");
              ids.push(id);
              yield* Ref.update(
                deliveries,
                (all) =>
                  new Map([
                    ...all,
                    [
                      id,
                      {
                        id,
                        requestId,
                        destination: connection.destination,
                        status: "pending",
                        attempts: [],
                      },
                    ],
                  ]),
              );
              yield* start(
                Effect.sleep("1 second").pipe(
                  Effect.andThen(attempt(id, 1, 0)),
                ),
              );
            }
            if (faults.ingestUnanswered === "stored") {
              return silence;
            }
            const ingested: Ingested = {
              status: 200,
              error: null,
              answer: "read",
              requestId,
              deliveryIds: ids,
            };
            return ingested;
          });

        /** An API call, unanswered while the service cannot be reached. */
        const reached = <A>(
          operation: string,
          call: Effect.Effect<A, ServiceError>,
        ): Effect.Effect<A, ServiceError> =>
          Effect.suspend(() =>
            faults.unreachable?.() === true
              ? Effect.fail(
                  new ServiceError({
                    operation,
                    status: null,
                    message: "no answer",
                  }),
                )
              : call,
          );

        /** Counts a call made, whether or not it is answered. */
        const called = (method: string) =>
          Effect.sync(() => options.onCall?.(method));

        return Service.of({
          ingestOrigin: Effect.andThen(
            called("ingestOrigin"),
            reached("addresses", Effect.succeed("https://in.example.test")),
          ),
          address: Effect.andThen(
            called("address"),
            reached("environment", Effect.succeed("acme-slug")),
          ),
          routing: Effect.andThen(
            called("routing"),
            reached(
              "routing",
              Effect.suspend(() =>
                faults.routingUnavailable === true
                  ? Effect.fail(
                      new ServiceError({
                        operation: "routing",
                        status: 503,
                        message: "The service is unavailable.",
                      }),
                    )
                  : Ref.get(routing),
              ),
            ),
          ),
          applyRouting: (document) =>
            Effect.andThen(
              called("applyRouting"),
              reached("applyRouting", Ref.set(routing, document)),
            ),
          send: (url, webhook) =>
            Effect.andThen(called("send"), send(url, webhook)),
          deliveries: (requestId) =>
            Effect.andThen(
              called("deliveries"),
              reached(
                "deliveries",
                Effect.map(
                  // Read, then held: what it answers is as it was when asked.
                  Effect.tap(
                    Ref.get(deliveries),
                    () => options.beforeRead?.() ?? Effect.void,
                  ),
                  (all) =>
                    [...all.values()]
                      .filter((delivery) => delivery.requestId === requestId)
                      .map(
                        (delivery) =>
                          new SaidDelivery({
                            id: delivery.id,
                            destination: delivery.destination,
                            status: delivery.status,
                            attemptCount: delivery.attempts.length,
                            attempts: delivery.attempts,
                          }),
                      ),
                ),
              ),
            ),
          replay: (deliveryId) =>
            Effect.andThen(
              called("replay"),
              // Told before it is known to be reached: a replay asked for
              // while the service cannot be reached was still asked for.
              Effect.andThen(
                Effect.sync(() => options.onReplay?.(deliveryId)),
                reached(
                  "replay",
                  Effect.gen(function* () {
                    const lost =
                      faults.replayUnanswered ?? faults.replayUnavailable;
                    const unanswered = new ServiceError({
                      operation: "replay",
                      status:
                        faults.replayUnavailable === undefined
                          ? null
                          : (faults.replayStatus ?? 503),
                      message:
                        faults.replayUnavailable === undefined
                          ? "no answer"
                          : faults.replayStatus === undefined
                            ? "The service is unavailable."
                            : `answered ${faults.replayStatus}`,
                    });
                    if (lost === "not made") {
                      return yield* unanswered;
                    }
                    const delivery = (yield* Ref.get(deliveries)).get(
                      deliveryId,
                    );
                    if (delivery === undefined) {
                      return;
                    }
                    yield* update(deliveryId, (current) => ({
                      ...current,
                      status: "pending",
                    }));
                    yield* start(
                      Effect.sleep("1 second").pipe(
                        Effect.andThen(
                          attempt(deliveryId, delivery.attempts.length + 1, 0),
                        ),
                      ),
                    );
                    if (lost === "made") {
                      return yield* unanswered;
                    }
                  }),
                ),
              ),
            ),
        });
      }),
    );
}
