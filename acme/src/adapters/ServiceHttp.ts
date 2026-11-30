/**
 * `Service` over HTTP: ingest and the public management API, as any
 * customer reaches them.
 *
 * What it reads it reads with small Schemas of its own, written from the
 * documentation and the API's published shapes, never the service's own
 * types: Acme imports nothing of the service but the canary contract. A
 * field it does not need is ignored, so the API may grow without breaking
 * it; one it needs that has gone is a `ServiceError`, which the report
 * shows as the service's.
 *
 * Webhooks are sent with no trace headers of Acme's, as a provider sends
 * them: what arrives at a receiver is only what the webhook carried.
 */
import { Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { Settings } from "../application/Settings.ts";
import {
  type Ingested,
  Service,
  ServiceError,
} from "../application/Service.ts";
import { RoutingDocument } from "../domain/Routing.ts";
import { SaidAttempt, SaidDelivery } from "../domain/Said.ts";
import type { Webhook } from "../domain/Webhook.ts";

/** `GET /v1/addresses`. */
const Addresses = Schema.Struct({ ingest: Schema.String });

/** `GET /v1/environments/:id`: only its slug matters here. */
const EnvironmentRecord = Schema.Struct({ slug: Schema.String });

/** `GET /v1/environments/:id/routing`. */
const AppliedRouting = Schema.Struct({ definition: RoutingDocument });

/** One entry of `GET .../requests/:id/deliveries`. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    destination: Schema.String,
    status: Schema.String,
    attemptCount: Schema.Int,
  }),
  attempts: Schema.Array(
    Schema.Struct({
      number: Schema.Int,
      outcome: Schema.Struct({
        _tag: Schema.String,
        status: Schema.optionalKey(Schema.Int),
      }),
    }),
  ),
});

/**
 * What ingest answers a webhook it stored: the request and its deliveries.
 * A 200 without them is the service's fault; one whose answer never
 * arrived whole may be the network's.
 */
const IngestAnswer = Schema.Struct({
  id: Schema.String,
  deliveries: Schema.Array(Schema.String),
});

/** A refusal's message, when the API gives one. */
const Refusal = Schema.Struct({ message: Schema.String });

/** What ingest says when it refuses a webhook: `{ "error": "..." }`. */
const IngestRefusal = Schema.Struct({ error: Schema.String });

/** An answer's text as `schema` says, or `undefined` when it is not. */
const readAs =
  <A>(decode: (text: unknown) => Option.Option<A>) =>
  (text: string): A | undefined =>
    Option.getOrUndefined(decode(text));
const decodeAnswer = readAs(
  Schema.decodeUnknownOption(Schema.fromJsonString(IngestAnswer)),
);
const decodeRefusal = readAs(
  Schema.decodeUnknownOption(Schema.fromJsonString(IngestRefusal)),
);

/** The most of a refusal's words kept with an event. */
const refusalLength = 200;

/**
 * How long a call may take, its whole answer read: a service that sends
 * its headers and then never finishes its body must not hold a tick.
 */
const timeout = Duration.seconds(20);

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const settings = yield* Settings;
    const client = yield* HttpClient.HttpClient;
    const api = settings.apiUrl.replace(/\/+$/, "");
    const environment = `/v1/environments/${encodeURIComponent(settings.environmentId)}`;

    const authorized = (request: HttpClientRequest.HttpClientRequest) =>
      settings.apiKey === null
        ? request
        : HttpClientRequest.bearerToken(
            request,
            Redacted.value(settings.apiKey),
          );

    /** Why a response was not the success expected, in a few words. */
    const refusal = (
      operation: string,
      response: HttpClientResponse.HttpClientResponse,
    ) =>
      response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Refusal)),
        Effect.map((body) => body.message),
        Effect.orElseSucceed(() => `answered ${response.status}`),
        Effect.flatMap((message) =>
          Effect.fail(
            new ServiceError({
              operation,
              status: response.status,
              message,
            }),
          ),
        ),
      );

    const call = <S extends Schema.Top>(
      operation: string,
      request: HttpClientRequest.HttpClientRequest,
      schema: S,
    ) =>
      Effect.suspend(() => {
        // The status, once the headers are in: a body that never ends is
        // still said to have come with it.
        let status: number | null = null;
        return client
          .execute(authorized(HttpClientRequest.acceptJson(request)))
          .pipe(
            Effect.mapError(
              (cause) =>
                new ServiceError({
                  operation,
                  status: null,
                  message: cause.message,
                }),
            ),
            Effect.flatMap((response) => {
              status = response.status;
              return response.status >= 200 && response.status < 300
                ? response.json.pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
                    Effect.mapError(
                      (cause) =>
                        new ServiceError({
                          operation,
                          status: response.status,
                          message: `its answer could not be read: ${cause.message}`,
                        }),
                    ),
                  )
                : refusal(operation, response);
            }),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  new ServiceError({
                    operation,
                    status,
                    message:
                      status === null
                        ? `no answer within ${Duration.format(timeout)}`
                        : `its answer did not finish within ${Duration.format(timeout)}`,
                  }),
                ),
            }),
          );
      }).pipe(Effect.withSpan(`Service.${operation}`));

    const ingestOrigin = call(
      "addresses",
      HttpClientRequest.get(`${api}/v1/addresses`),
      Addresses,
    ).pipe(Effect.map((addresses) => addresses.ingest));

    const address = call(
      "environment",
      HttpClientRequest.get(`${api}${environment}`),
      EnvironmentRecord,
    ).pipe(Effect.map((found) => found.slug));

    const routing = call(
      "routing",
      HttpClientRequest.get(`${api}${environment}/routing`),
      AppliedRouting,
    ).pipe(Effect.map((applied) => applied.definition));

    const applyRouting = (document: RoutingDocument) =>
      call(
        "applyRouting",
        HttpClientRequest.put(`${api}${environment}/routing`).pipe(
          HttpClientRequest.bodyText(
            JSON.stringify(Schema.encodeSync(RoutingDocument)(document)),
            "application/json",
          ),
        ),
        Schema.Unknown,
      ).pipe(Effect.asVoid);

    const send = (url: string, webhook: Webhook): Effect.Effect<Ingested> =>
      Effect.suspend(() => {
        // Once the headers are in, ingest has answered, whatever its body does.
        let status: number | null = null;
        return client
          .execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeaders(webhook.headers),
              HttpClientRequest.bodyUint8Array(
                webhook.body,
                webhook.headers["content-type"] ?? "application/octet-stream",
              ),
            ),
          )
          .pipe(
            Effect.tap((response) =>
              Effect.sync(() => {
                status = response.status;
              }),
            ),
            Effect.flatMap((response) =>
              // Read whole first, then judged: a body cut off on the way is
              // told apart from one that came, and was not what it should be.
              response.text.pipe(
                Effect.map((text) => ({ text })),
                Effect.catch((cause) =>
                  Effect.succeed({ unread: cause.message }),
                ),
                Effect.map((body): Ingested => {
                  if ("unread" in body) {
                    return {
                      status: response.status,
                      error: `its answer could not be read: ${body.unread}`,
                      answer: "unreadable",
                      requestId: null,
                      deliveryIds: null,
                    };
                  }
                  // Only a 200 is a webhook stored: whatever another
                  // status's body holds, it names no request of Acme's.
                  if (response.status === 200) {
                    const answer = decodeAnswer(body.text);
                    return answer !== undefined
                      ? {
                          status: response.status,
                          error: null,
                          answer: "read",
                          requestId: answer.id,
                          deliveryIds: answer.deliveries,
                        }
                      : {
                          status: response.status,
                          error: "its answer had no request id and deliveries",
                          answer: "malformed",
                          requestId: null,
                          deliveryIds: null,
                        };
                  }
                  // What a refusal said, so the report can say why.
                  const said =
                    decodeRefusal(body.text)
                      ?.error.trim()
                      .slice(0, refusalLength) ?? "";
                  return {
                    status: response.status,
                    error: said === "" ? `answered ${response.status}` : said,
                    answer: "read",
                    requestId: null,
                    deliveryIds: null,
                  };
                }),
              ),
            ),
            // Over the answer read too: a body that never ends holds nothing.
            Effect.timeout(timeout),
            Effect.catch((cause) =>
              Effect.succeed<Ingested>(
                status === null
                  ? {
                      status: 0,
                      error: cause.message,
                      answer: null,
                      requestId: null,
                      deliveryIds: null,
                    }
                  : {
                      status,
                      error: `its answer did not finish within ${Duration.format(timeout)}`,
                      answer: "unreadable",
                      requestId: null,
                      deliveryIds: null,
                    },
              ),
            ),
          );
      }).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.withSpan("Service.send"),
      );

    const deliveries = (requestId: string) =>
      call(
        "deliveries",
        HttpClientRequest.get(
          `${api}${environment}/requests/${encodeURIComponent(requestId)}/deliveries`,
        ),
        Schema.Array(DeliveryDetail),
      ).pipe(
        Effect.map((details) =>
          details.map(
            (detail) =>
              new SaidDelivery({
                id: detail.delivery.id,
                destination: detail.delivery.destination,
                status: detail.delivery.status,
                attemptCount: detail.delivery.attemptCount,
                attempts: detail.attempts.map(
                  (attempt) =>
                    new SaidAttempt({
                      number: attempt.number,
                      outcome: attempt.outcome._tag,
                      status: attempt.outcome.status ?? null,
                    }),
                ),
              }),
          ),
        ),
      );

    // A 2xx is a replay accepted, whatever becomes of its body: its body
    // is never read, so it cannot be mistaken for a refusal.
    const replay = (deliveryId: string) =>
      Effect.suspend(() => {
        let status: number | null = null;
        return client
          .execute(
            authorized(
              HttpClientRequest.acceptJson(
                HttpClientRequest.post(
                  `${api}${environment}/deliveries/${encodeURIComponent(deliveryId)}/replay`,
                ),
              ),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new ServiceError({
                  operation: "replay",
                  status: null,
                  message: cause.message,
                }),
            ),
            Effect.flatMap((response) => {
              status = response.status;
              return response.status >= 200 && response.status < 300
                ? Effect.void
                : refusal("replay", response);
            }),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  new ServiceError({
                    operation: "replay",
                    status,
                    message:
                      status === null
                        ? `no answer within ${Duration.format(timeout)}`
                        : `its answer did not finish within ${Duration.format(timeout)}`,
                  }),
                ),
            }),
          );
      }).pipe(Effect.withSpan("Service.replay"));

    return Service.of({
      ingestOrigin,
      address,
      routing,
      applyRouting,
      send,
      deliveries,
      replay,
    });
  }),
);
