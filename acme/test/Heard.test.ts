/**
 * Every call Acme makes to the service is heard, inside a tick or a run:
 * each of `Service`'s methods, through `Heard.listening`, is noted once,
 * the API's by the status it failed with and ingest's by the status it
 * answered. A method added to `Service` that `listening` passes through
 * unheard fails here: the telling would never learn the service was out
 * of reach through it. Outside a tick or a run, nothing is noted.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Redacted } from "effect";
import * as Heard from "../src/application/Heard.ts";
import { Service, ServiceError } from "../src/application/Service.ts";
import { RoutingDocument } from "../src/domain/Routing.ts";

/** Every API call fails 503; ingest answers 202. */
const failing = (operation: string) =>
  Effect.fail(
    new ServiceError({ operation, status: 503, message: "unavailable" }),
  );

const Stub = Layer.succeed(
  Service,
  Service.of({
    ingestOrigin: failing("ingestOrigin"),
    address: failing("address"),
    routing: failing("routing"),
    applyRouting: () => failing("applyRouting"),
    secrets: failing("secrets"),
    setSourceSecret: () => failing("setSourceSecret"),
    destinationSecret: () => failing("destinationSecret"),
    request: () => failing("request"),
    send: () =>
      Effect.succeed({
        status: 202,
        error: null,
        answer: "read" as const,
        requestId: null,
        deliveryIds: null,
      }),
    deliveries: () => failing("deliveries"),
    replay: () => failing("replay"),
  }),
);

/** Calls each of the service's methods once, ignoring what it answers. */
const callEach = Effect.gen(function* () {
  const service = yield* Service;
  const calls: ReadonlyArray<Effect.Effect<unknown, ServiceError>> = [
    service.ingestOrigin,
    service.address,
    service.routing,
    service.applyRouting(
      new RoutingDocument({ destinations: {}, connections: [] }),
    ),
    service.secrets,
    service.setSourceSecret("stripe", Redacted.make("whsec_x")),
    service.destinationSecret("billing"),
    service.request("req_1"),
    service.deliveries("req_1"),
    service.replay("dlv_1"),
  ];
  for (const call of calls) {
    yield* Effect.result(call);
  }
  yield* service.send("https://in.example.test/stripe", {
    headers: {},
    body: new Uint8Array(),
  });
  return calls.length;
});

it.effect("every call to the service is heard, each once", () =>
  Effect.gen(function* () {
    const heard = yield* Heard.make;
    const apiCalls = yield* callEach.pipe(
      Effect.provideService(Heard.Hearing, heard),
    );
    const statuses = yield* heard.statuses;
    expect(statuses.api).toEqual(Array.from({ length: apiCalls }, () => 503));
    expect(statuses.ingest).toEqual([202]);
  }).pipe(Effect.provide(Heard.listening.pipe(Layer.provide(Stub)))),
);

it.effect("outside a tick or a run, nothing is noted", () =>
  Effect.gen(function* () {
    const heard = yield* Heard.make;
    yield* callEach;
    expect(yield* heard.statuses).toEqual({ ingest: [], api: [] });
  }).pipe(Effect.provide(Heard.listening.pipe(Layer.provide(Stub)))),
);
