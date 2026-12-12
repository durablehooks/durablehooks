/**
 * Exercise one registry entry in a fresh in-memory environment. Only the
 * remote APIs and the destination are simulated. No Fetch client or
 * deployment credentials are in this graph.
 */
import { setup } from "../../apps/api/src/ProviderHooks.ts";
import {
  SourceName,
  DestinationName,
} from "@durablehooks/routing/domain/Names";
import { responseStatus } from "@durablehooks/delivery/domain/Attempt";
import { Clock, Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";
import * as Destinations from "../../apps/environment/test/support/Destinations.ts";
import * as ObjectHarness from "../../apps/environment/test/support/ObjectHarness.ts";
import { routing, urlOf } from "../../apps/environment/test/support/Routes.ts";
import { github } from "./GitHub.ts";
import { polar } from "./Polar.ts";
import type { Provider } from "./Provider.ts";
import { simulate } from "./Simulator.ts";
import data from "../../packages/api/src/catalogue.json" with { type: "json" };

export const providers: readonly Provider[] = [polar, github];

export class SetupFailure extends Schema.TaggedError<SetupFailure>()(
  "SetupFailure",
  {
    reason: Schema.Literals([
      "Unsupported event",
      "Registration failed",
      "Unexpected delivery",
    ]),
  },
) {}

export const run = Effect.fn("Connections.run")(function* (
  provider: Provider,
  event: string = provider.events[0],
) {
  const { name, verify } = provider;
  if (
    !Schema.is(Schema.Literals(provider.events))(event) ||
    !data[name].events.includes(event)
  )
    return yield* new SetupFailure({ reason: "Unsupported event" });

  const subscription = {
    url: `https://ingest.example.com/in/demo/${name}`,
    event,
  };
  const server = simulate(subscription);
  const h = yield* ObjectHarness.make();
  const destination = urlOf("preview");
  yield* h.client.applyRouting(
    routing({
      destinations: { preview: { url: destination, retries: 1 } },
      connections: [],
    }),
  );
  yield* setup(
    h.client,
    {
      source: SourceName.make(name),
      destination: DestinationName.make("preview"),
    },
    {
      source: name,
      destination: "preview",
      provider: name,
      events: [event],
      token: provider.token,
      ...(provider.repository ? { repository: provider.repository } : {}),
      ...(provider.sandbox !== undefined ? { sandbox: provider.sandbox } : {}),
    },
    subscription.url,
    "anyone",
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, server.client),
    Effect.provide(SecureRandom.layerWebCrypto),
    Effect.mapError(() => new SetupFailure({ reason: "Registration failed" })),
  );
  const sender = server.sender();
  if (!sender)
    return yield* new SetupFailure({ reason: "Registration failed" });

  let attempts = 0;
  h.destinations.answer(destination, () =>
    Destinations.status(++attempts === 1 ? 503 : 202),
  );
  const { body, headers } = sender(
    Math.floor((yield* Clock.currentTimeMillis) / 1000),
  );
  const send = (payload: string) =>
    h.receive("/" + name, {
      body: payload,
      headers: { "content-type": "application/json", ...headers },
    });
  // One extra byte keeps the JSON valid but invalidates the signature.
  const altered = yield* send(body + " ");
  const received = yield* send(body);
  const [id] = received.deliveries;
  if (!id || received.deliveries.length !== 1)
    return yield* new SetupFailure({ reason: "Unexpected delivery" });
  const { delivery, attempts: history } = yield* h.settled(id);
  const arrivals = h.destinations.arrivalsOf(id);
  const result = {
    provider: name,
    title: provider.title,
    endpoint: subscription.url,
    event: received.request.eventType,
    scheme: received.request.verification?.scheme,
    verification: received.request.verification?.status,
    altered: { held: altered.held, deliveries: altered.deliveries.length },
    destination,
    status: delivery.status,
    responses: history.map((attempt) => responseStatus(attempt.outcome)),
    intact:
      arrivals.length === 2 &&
      arrivals.every(
        (arrival) => new TextDecoder().decode(arrival.body) === body,
      ),
  };
  if (
    !result.altered.held ||
    result.altered.deliveries ||
    result.verification !== "verified" ||
    result.event !== event ||
    result.scheme !== verify ||
    result.responses[0] !== 503 ||
    result.responses[1] !== 202 ||
    !result.intact ||
    result.status !== "delivered"
  )
    return yield* new SetupFailure({ reason: "Unexpected delivery" });
  return result;
});
