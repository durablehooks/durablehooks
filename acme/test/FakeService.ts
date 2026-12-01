/**
 * An in-memory model of the service, for driving Acme's whole loop with a
 * `TestClock`: it accepts a webhook, makes a delivery per connection of
 * its source, calls Acme's receivers as attempts with the three headers,
 * retries on the waits it is given, replays when asked, and answers the
 * API's reads, as the documentation says the service does.
 *
 * Every attempt also carries the service's own signature, as every real
 * delivery does: `webhook-id` (the delivery's id), `webhook-timestamp`
 * (the attempt's time) and `webhook-signature`, the Standard Webhooks
 * HMAC under the destination's signing secret, which the model makes the
 * first time it is asked and shows (`destinationSecret`).
 *
 * A source routing says verifies as Stripe (`sources`) is checked as the
 * service checks it: the source's secret, which Acme sets, five minutes'
 * tolerance against the moment it arrives. One that fails is stored, held
 * and answered 401 with its id, and given no delivery; one that passes is
 * delivered with a Stripe signature made fresh at every attempt and
 * `x-durablehooks-verified: true`. The model signs with `node:crypto`,
 * apart from the code under test. With `before`, it is a service from
 * before sources verified: no secret endpoints (404), and `sources`
 * dropped from routing it applies; with `refuseSources`, a service that
 * refuses routing with `sources` (400), as a service does whose Schema or
 * registry will not take them; with `refuseRouting`, one that refuses the
 * first routings applied with a status (a 429, a 401) that says nothing of
 * `sources`.
 *
 * And it can fall short, as the real one might: drop an attempt (never
 * make it), delay one, or change the body on the way, and get signatures
 * wrong (`SignatureFaults`). The tests check that each makes the matching
 * event wrong, with the right finding.
 */
import { createHash, createHmac } from "node:crypto";
import {
  Clock,
  type Context,
  Effect,
  Layer,
  Redacted,
  Ref,
  Scope,
} from "effect";
import { DestinationSecrets } from "../src/application/DestinationSecrets.ts";
import * as Receiver from "../src/application/Receiver.ts";
import {
  type Ingested,
  type SecretState,
  Service,
  ServiceError,
} from "../src/application/Service.ts";
import { RoutingDocument } from "../src/domain/Routing.ts";
import {
  SaidAttempt,
  SaidDelivery,
  SaidRequest,
  SaidVerification,
} from "../src/domain/Said.ts";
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
  /** What it gets wrong of signatures. */
  readonly signatures?: SignatureFaults;
}

/** Ways the service might get a verifying source's signatures wrong. */
export interface SignatureFaults {
  /** A verified webhook's Stripe signature is forwarded as sent, never made fresh. */
  readonly stale?: boolean;
  /** Every attempt carries the first attempt's signatures and times. */
  readonly reuseFirst?: boolean;
  /** No `webhook-id`, `webhook-timestamp` or `webhook-signature`. */
  readonly oursMissing?: boolean;
  /** Ours is made with a secret other than the one it shows. */
  readonly oursWrong?: boolean;
  /** No `x-durablehooks-verified`. */
  readonly verifiedMissing?: boolean;
  /**
   * Not a fault: each destination's signing secret is rolled, keeping
   * nothing, once its first attempt has been made; from then on the
   * service signs with, and shows, the new one.
   */
  readonly rolled?: boolean;
  /**
   * A webhook that fails its check is `delivered` as if it passed, or
   * `accepted`: answered 200, and still held.
   */
  readonly forged?: "delivered" | "accepted";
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
  readonly source: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  /** `null` when its source does not verify. */
  readonly verification: {
    readonly status: "verified" | "failed";
    readonly reason: string | null;
  } | null;
}

const unixSeconds = (millis: number) => Math.floor(millis / 1000);

/** Stripe's signature of a body at `t`, as Stripe makes it. */
const stripeSignature = (secret: string, t: number, body: Uint8Array) =>
  `t=${t},v1=${createHmac("sha256", secret)
    .update(`${t}.`)
    .update(body)
    .digest("hex")}`;

/** Whether a `Stripe-Signature` is Stripe's for the body, within five minutes of `now`. */
const stripeVerifies = (
  secret: string | undefined,
  header: string | undefined,
  body: Uint8Array,
  now: number,
): string | null => {
  if (secret === undefined) {
    return "NoSecret";
  }
  if (header === undefined) {
    return "MissingHeader";
  }
  const items = header.split(",").map((item) => item.split("="));
  const t = Number(items.find(([key]) => key === "t")?.[1]);
  if (!Number.isInteger(t)) {
    return "MalformedHeader";
  }
  if (Math.abs(unixSeconds(now) - t) > 300) {
    return "TimestampOutside";
  }
  const expected = stripeSignature(secret, t, body).split("v1=")[1];
  return items.some(([key, value]) => key === "v1" && value === expected)
    ? null
    : "NoMatch";
};

/** The signing secret the model shows for a destination: `whsec_` and base64. */
export const destinationSecretOf = (destination: string): string =>
  `whsec_${createHash("sha256")
    .update(`model-destination:${destination}`)
    .digest("base64")}`;

/** The service's own signature, as Standard Webhooks makes one. */
const ourSignature = (
  secret: string,
  id: string,
  t: number,
  body: Uint8Array,
) =>
  `v1,${createHmac(
    "sha256",
    Buffer.from(secret.slice("whsec_".length), "base64"),
  )
    .update(`${id}.${t}.`)
    .update(body)
    .digest("base64")}`;

/**
 * The hop's headers the service drops, and any claiming to be its own, as
 * `ForwardedHeaders` does.
 */
const dropped = (name: string) =>
  name.startsWith("x-forwarded-") ||
  name.startsWith("cf-") ||
  name.startsWith("x-durablehooks-") ||
  ["host", "connection", "content-length"].includes(name);

/** The model, with what it was asked kept for a test to read. */
export class FakeService {
  static readonly layer = (options: {
    readonly waits: ReadonlyArray<number>;
    readonly faults?: Faults;
    /** A service from before sources verified: no secret endpoints, `sources` dropped. */
    readonly before?: boolean;
    /** A service that refuses routing with `sources`, with a 400. */
    readonly refuseSources?: boolean;
    /** A service that refuses the first `times` routings applied, with `status`. */
    readonly refuseRouting?: {
      readonly status: number;
      readonly times: number;
    };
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
        /** How many routings `refuseRouting` has refused. */
        const routingRefused = yield* Ref.make(0);
        const requests = yield* Ref.make(new Map<string, Request>());
        const deliveries = yield* Ref.make(new Map<string, Delivery>());
        const counter = yield* Ref.make(0);
        /** Sources' secrets as Acme set them, by name. */
        const sourceSecrets = yield* Ref.make(new Map<string, string>());
        const sigFaults = faults.signatures ?? {};
        /** Destinations whose signing secret `rolled` has rolled. */
        const rolled = new Set<string>();
        const signingSecretOf = (destination: string) =>
          rolled.has(destination)
            ? destinationSecretOf(`rolled-${destination}`)
            : destinationSecretOf(destination);
        // The receivers are called as Acme's routes would call them, with
        // the destinations' secrets read from this model's API.
        const context =
          yield* Effect.context<
            Exclude<Receiver.ReceiveServices, DestinationSecrets>
          >();
        const made: {
          receiverSecrets?: Context.Service.Shape<typeof DestinationSecrets>;
        } = {};
        const missing = (operation: string) =>
          new ServiceError({
            operation,
            status: 404,
            message: "Not found",
          });

        /** How routing says a source verifies, if it does. */
        const verifies = (document: RoutingDocument, source: string) =>
          document.sources?.[source]?.verify === "stripe";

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

        /** The signatures of the first attempt, for `reuseFirst`. */
        const firstSigned = new Map<string, Record<string, string>>();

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
            // Signed as it is handed out: ours always, and a verified
            // request's provider signature made fresh.
            const t = unixSeconds(yield* Clock.currentTimeMillis);
            let signedNow: Record<string, string> = {};
            if (!sigFaults.oursMissing) {
              const secret = sigFaults.oursWrong
                ? destinationSecretOf(`not-${delivery.destination}`)
                : signingSecretOf(delivery.destination);
              signedNow["webhook-id"] = delivery.id;
              signedNow["webhook-timestamp"] = String(t);
              signedNow["webhook-signature"] = ourSignature(
                secret,
                delivery.id,
                t,
                request.body,
              );
            }
            if (request.verification !== null) {
              const source = (yield* Ref.get(sourceSecrets)).get(
                request.source,
              );
              if (
                request.verification.status === "verified" &&
                source !== undefined &&
                !sigFaults.stale
              ) {
                signedNow["stripe-signature"] = stripeSignature(
                  source,
                  t,
                  request.body,
                );
              }
              if (!sigFaults.verifiedMissing) {
                headers["x-durablehooks-verified"] = String(
                  request.verification.status === "verified",
                );
              }
            }
            if (sigFaults.reuseFirst) {
              signedNow = firstSigned.get(delivery.id) ?? signedNow;
              firstSigned.set(delivery.id, signedNow);
            }
            Object.assign(headers, signedNow);
            const { receiverSecrets } = made;
            if (receiverSecrets === undefined) {
              return;
            }
            const answer = yield* Receiver.receive({
              receiver: receiverOf(target.url),
              headers,
              body,
            }).pipe(
              Effect.provideContext(context),
              Effect.provideService(DestinationSecrets, receiverSecrets),
              Effect.orDie,
            );
            if (sigFaults.rolled === true) {
              rolled.add(delivery.destination);
            }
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
            const document = yield* Ref.get(routing);
            // Verified as it arrives, against the moment it arrives.
            const reason =
              !options.before && verifies(document, source)
                ? stripeVerifies(
                    (yield* Ref.get(sourceSecrets)).get(source),
                    webhook.headers["stripe-signature"],
                    webhook.body,
                    yield* Clock.currentTimeMillis,
                  )
                : undefined;
            const verification =
              reason === undefined
                ? null
                : reason === null || sigFaults.forged === "delivered"
                  ? { status: "verified" as const, reason: null }
                  : { status: "failed" as const, reason };
            yield* Ref.update(
              requests,
              (all) =>
                new Map([
                  ...all,
                  [
                    requestId,
                    {
                      id: requestId,
                      source,
                      headers: webhook.headers,
                      body: webhook.body,
                      verification,
                    },
                  ],
                ]),
            );
            if (verification?.status === "failed") {
              // Stored and held: no delivery, and the sender told 401.
              return {
                status: sigFaults.forged === "accepted" ? 200 : 401,
                error:
                  sigFaults.forged === "accepted"
                    ? null
                    : "The webhook's signature could not be verified. It was stored and held.",
                answer: "read",
                requestId,
                deliveryIds: sigFaults.forged === "accepted" ? [] : null,
              } satisfies Ingested;
            }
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

        const service = Service.of({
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
              reached(
                "applyRouting",
                Effect.gen(function* () {
                  if (
                    options.refuseRouting !== undefined &&
                    (yield* Ref.getAndUpdate(routingRefused, (n) => n + 1)) <
                      options.refuseRouting.times
                  ) {
                    return yield* new ServiceError({
                      operation: "applyRouting",
                      status: options.refuseRouting.status,
                      message: "Not now.",
                    });
                  }
                  if (options.refuseSources && document.sources !== undefined) {
                    return yield* new ServiceError({
                      operation: "applyRouting",
                      status: 400,
                      message: "The routing could not be read.",
                    });
                  }
                  // From before: what it does not know of is dropped.
                  const held = options.before
                    ? new RoutingDocument({
                        destinations: document.destinations,
                        connections: document.connections,
                      })
                    : document;
                  yield* Ref.set(routing, held);
                  return held;
                }),
              ),
            ),
          secrets: Effect.andThen(
            called("secrets"),
            reached(
              "secrets",
              Effect.suspend(() =>
                options.before
                  ? Effect.fail(missing("secrets"))
                  : Effect.map(Ref.get(sourceSecrets), (all) =>
                      [...all.entries()].map(([name, secret]): SecretState => ({
                        kind: "source",
                        name,
                        lastFour: secret.slice(-4),
                      })),
                    ),
              ),
            ),
          ),
          setSourceSecret: (source, secret) =>
            Effect.andThen(
              called("setSourceSecret"),
              reached(
                "setSourceSecret",
                Effect.suspend(() =>
                  options.before
                    ? Effect.fail(missing("setSourceSecret"))
                    : Ref.update(sourceSecrets, (all) =>
                        new Map(all).set(source, Redacted.value(secret)),
                      ),
                ),
              ),
            ),
          destinationSecret: (destination) =>
            Effect.andThen(
              called("destinationSecret"),
              reached(
                "destinationSecret",
                Effect.suspend(() =>
                  options.before
                    ? Effect.fail(missing("destinationSecret"))
                    : Effect.sync(() =>
                        Redacted.make(signingSecretOf(destination)),
                      ),
                ),
              ),
            ),
          request: (requestId) =>
            Effect.andThen(
              called("request"),
              reached(
                "request",
                Effect.suspend(() =>
                  options.before
                    ? Effect.fail(missing("request"))
                    : Effect.gen(function* () {
                        const found = (yield* Ref.get(requests)).get(requestId);
                        if (found === undefined) {
                          return yield* missing("request");
                        }
                        return new SaidRequest({
                          verification:
                            found.verification === null
                              ? null
                              : new SaidVerification({
                                  status: found.verification.status,
                                  mode: "enforce",
                                  reason: found.verification.reason,
                                }),
                        });
                      }),
                ),
              ),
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
        const secrets = yield* DestinationSecrets.make(service);
        made.receiverSecrets = secrets;
        return service;
      }),
    );
}
