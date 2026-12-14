/** Use the ordinary environment's routing, signature checks, publication,
 * claims and replay. Only the receivers are examples. No URL is fetched. */
import * as Trial from "@durablehooks/api/Sandbox";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Publication } from "@durablehooks/routing/domain/Publication";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { DateTime, Effect, Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import type * as EnvironmentClient from "./EnvironmentClient.ts";

type Client = ReturnType<typeof EnvironmentClient.make>;
const billing = "https://billing.example.com/events";
const analytics = "https://analytics.example.com/events";
const subscriber = "https://subscriber.example.com/events";
const routing = Schema.decodeUnknownSync(RoutingDefinition)({
  sources: { polar: { verify: "polar" } },
  destinations: {
    billing: { url: billing, retries: 0 },
    analytics: { url: analytics, retries: 0 },
    "acme.main": { url: subscriber, events: ["invoice.paid"], retries: 0 },
  },
  connections: [
    { source: "polar", destination: "analytics" },
    { source: "polar", destination: "billing" },
  ],
});

export const configure = Effect.fn("Sandbox.configure")(function* (
  client: Client,
) {
  yield* client.applyRouting(routing);
  yield* client.setSourceSecret({
    source: "polar",
    secret: SigningSecret.make(
      "whsec_" + Base64.encode(crypto.getRandomValues(new Uint8Array(32))),
    ),
    keepPreviousSeconds: 0,
    setBy: "anyone",
  });
});

export const exercise = Effect.fn("Sandbox.exercise")(function* (
  client: Client,
  state: Trial.State,
  action: Trial.Action,
) {
  const updated = { ...state, last: action };
  let jobs: ReadonlyArray<DeliveryId> = [];
  if (action === "send") {
    const event = yield* client.publish(
      Schema.decodeUnknownSync(Publication)({
        recipient: "acme",
        id: "invoice_" + state.revision,
        type: "invoice.paid",
        data: { amount: 1500, currency: "usd" },
      }),
    );
    jobs = event.deliveries;
  } else if (action === "receive" || action === "tamper") {
    const event = yield* client.testEvent({
      source: "polar",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(
        JSON.stringify({
          type: "subscription.active",
          data: { id: "sub_" + state.revision, status: "active" },
        }),
      ),
      fault: action === "tamper" ? "tampered" : null,
    });
    if (event.held) updated.held++;
    if (event.request.verification?.status === "verified") updated.verified++;
    jobs = event.deliveries;
  } else if (action === "replay") {
    const previous = Trial.latestBilling(state);
    if (!previous) return yield* Effect.die("No billing attempt");
    yield* client.replayDelivery(previous.id, "anyone");
    jobs = [previous.id];
  }
  for (const id of jobs) {
    const job = yield* client.claimDelivery(id);
    if (Option.isNone(job)) return yield* Effect.die("No sandbox job");
    const { url, claimId } = job.value;
    if (url !== billing && url !== analytics && url !== subscriber)
      return yield* Effect.die("Unknown example app");
    const app =
      url === billing
        ? "Billing"
        : url === analytics
          ? "Analytics"
          : "Subscriber";
    const duplicate =
      state.protected &&
      state.attempts.some((a) => a.id === id && a.status === 204);
    const outcome =
      app === "Analytics"
        ? "Recorded"
        : app === "Subscriber"
          ? "Received"
          : !Trial.latestBilling(state)
            ? "Unavailable"
            : duplicate
              ? "Duplicate ignored"
              : "Access granted";
    const status = outcome === "Unavailable" ? 503 : 204;
    yield* client.recordAttempt({
      deliveryId: id,
      claimId,
      startedAt: yield* DateTime.now,
      durationMillis: 0,
      outcome: new Responded({
        status,
        contentType: null,
        bodyExcerpt: new Uint8Array(),
      }),
    });
    if (outcome === "Access granted") updated.grants++;
    updated.attempts = [...updated.attempts, { id, app, status, outcome }];
  }
  return updated;
});
