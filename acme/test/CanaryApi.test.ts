/**
 * `CanaryApi` as Acme serves it, through the same routes the Worker
 * serves, called with a client derived from the contract: what the admin
 * Worker of the service does. Without the token nothing is said or sent;
 * with it, a run, the report, a page of events and one event decode with
 * the contract's own Schemas, an event Acme does not keep is
 * `CanaryEventNotFound`, a scenario it does not have
 * `CanaryUnknownScenario`, and a run that could send nothing
 * `CanaryCannotSend`.
 *
 * The routes run on the test's clock, set to noon and moved only by the
 * test, so the events the run sent are still open when they are read.
 */
import { expect } from "bun:test";
import { CanaryApi, CanaryEventId } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { Clock, Context, DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
} from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as CanaryHandlers from "../src/http/CanaryHandlers.ts";
import * as Hooks from "../src/http/Hooks.ts";
import { all } from "../src/scenarios/Scenarios.ts";
import * as Signing from "../src/domain/Signing.ts";
import { at, CryptoAtOnce, reportToken, signingSecret } from "./support.ts";
import type { Faults } from "./FakeService.ts";
import { worldOf } from "./World.ts";

const origin = "http://acme.test";

/** Acme's routes as a web handler, on the services of a fresh world. */
const servedWith = Effect.fnUntraced(function* (faults: Faults = {}) {
  yield* TestClock.setTime(DateTime.toEpochMillis(at("2026-11-30T12:00:00Z")));
  // The routes are run apart from the test, so they are given its clock.
  const services = Context.add(
    yield* Layer.build(worldOf({ waits: [1, 1], faults })),
    Clock.Clock,
    yield* Clock.Clock,
  );
  const app = Layer.mergeAll(CanaryHandlers.layer, Hooks.layer).pipe(
    HttpRouter.provideRequest(Layer.succeedContext(services)),
    Layer.provide(Layer.succeedContext(services)),
    Layer.provide(HttpServer.layerServices),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(app, {
    disableLogger: true,
  });
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
  const fetch = (path: string, init: RequestInit = {}) =>
    Effect.promise(() => handler(new Request(`${origin}${path}`, init)));
  const client = (token: string | null) =>
    HttpApiClient.make(CanaryApi, {
      baseUrl: origin,
      transformClient: (client) =>
        token === null
          ? client
          : client.pipe(
              HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
            ),
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, ((input, init) =>
        handler(new Request(input, init))) as typeof globalThis.fetch),
    );
  return { fetch, client };
});

const served = servedWith();

const bearer = { authorization: `Bearer ${reportToken}` };

it.effect("says nothing without the report token", () =>
  Effect.gen(function* () {
    const acme = yield* served;
    for (const path of ["/report", "/events", "/events/x"]) {
      const response = yield* acme.fetch(path);
      expect(response.status).toBe(401);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        _tag: "CanaryUnauthorized",
      });
    }
    const wrong = yield* acme.fetch("/report", {
      headers: { authorization: "Bearer not-the-token" },
    });
    expect(wrong.status).toBe(401);
    const refused = yield* (yield* acme.client(null)).report
      .get()
      .pipe(Effect.flip);
    expect(refused._tag).toBe("CanaryUnauthorized");
    const tick = yield* acme.fetch("/tick", { method: "POST" });
    expect(tick.status).toBe(401);
    const run = yield* acme.fetch("/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(run.status).toBe(401);
    // Nothing was sent.
    const client = yield* acme.client(reportToken);
    expect((yield* client.report.events({ query: {} })).events).toHaveLength(0);
  }),
);

it.effect(
  "serves the report, the events and one event, in the contract's shapes",
  () =>
    Effect.gen(function* () {
      const acme = yield* served;
      const client = yield* acme.client(reportToken);
      const run = yield* client.runs.fire({ payload: {} });
      expect(run.events.map((event) => event.scenario)).toEqual(
        all.map((scenario) => scenario.name),
      );
      expect(run.unsent).toBeNull();
      const did = { sent: run.events.length };
      // Read just after the run (the report counts what was sent before
      // it), and before the model makes any attempt, a second after.
      yield* TestClock.adjust("500 millis");
      const tick = yield* acme.fetch("/tick", {
        method: "POST",
        headers: bearer,
      });
      expect(tick.status).toBe(200);
      // It checks what the run sent, which is due a check at once, and
      // sends nothing. Only the forged event is read back yet: ingest
      // answered it 401, so nothing more of it is waited for, and its
      // deliveries and its request are two fetches.
      expect(yield* Effect.promise(() => tick.json())).toEqual({
        checked: did.sent,
        pruned: 0,
        fetches: 2,
        told: 0,
      });

      const report = yield* client.report.get();
      expect(report.scenarios.map((scenario) => scenario.name)).toEqual(
        all.map((scenario) => scenario.name),
      );
      expect(report.sent).toBe(did.sent);
      expect(report.lastSentAt).not.toBeNull();
      expect(report.target.api).toBe("https://api.example.test");
      // Exactly 24: 23 whole hours and the one under way, from the hour.
      expect(report.scenarios[0]?.hours.length).toBe(24);
      expect(DateTime.toEpochMillis(report.from) % 3_600_000).toBe(0);

      const page = yield* client.report.events({ query: { limit: 2 } });
      expect(page.events).toHaveLength(2);
      expect(page.next).toBe(page.events[1]?.id ?? null);
      const rest = yield* client.report.events({
        query: { limit: 100, before: page.next ?? undefined },
      });
      expect(rest.events.length + 2).toBe(did.sent);
      expect(rest.next).toBeNull();

      const first = page.events[0];
      if (first === undefined) throw new Error("no event");
      const event = yield* client.report.event({
        params: { eventId: first.id },
      });
      expect(event.id).toBe(first.id);
      expect(event.verdict).toBe("open");
      expect(event.steps.map((step) => step.name).slice(0, 2)).toEqual([
        "Sent",
        "Routed",
      ]);

      const missing = yield* client.report
        .event({
          params: { eventId: CanaryEventId.make("20000101T0000Z-none-00") },
        })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("CanaryEventNotFound");
    }),
);

it.effect("a run of one scenario sends one event of it", () =>
  Effect.gen(function* () {
    const acme = yield* served;
    const client = yield* acme.client(reportToken);
    const run = yield* client.runs.fire({
      payload: { scenarios: ["replay"] },
    });
    expect(run.events.map((event) => event.scenario)).toEqual(["replay"]);
    const page = yield* client.report.events({ query: {} });
    expect(page.events.map((event) => event.id)).toEqual(
      run.events.map((event) => event.id),
    );
  }),
);

it.effect("a run naming a scenario Acme does not have is refused whole", () =>
  Effect.gen(function* () {
    const acme = yield* served;
    const client = yield* acme.client(reportToken);
    const refused = yield* client.runs
      .fire({ payload: { scenarios: ["steady", "nope"] } })
      .pipe(Effect.flip);
    expect(refused._tag).toBe("CanaryUnknownScenario");
    if (refused._tag !== "CanaryUnknownScenario") return;
    expect(refused.scenarios).toEqual(["nope"]);
    expect((yield* client.report.events({ query: {} })).events).toHaveLength(0);
  }),
);

it.effect(
  "a run that cannot confirm the routing is a 503 with Acme's own sentence, and sends nothing",
  () =>
    Effect.gen(function* () {
      const acme = yield* servedWith({ routingUnavailable: true });
      const response = yield* acme.fetch("/runs", {
        method: "POST",
        headers: { ...bearer, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(503);
      const client = yield* acme.client(reportToken);
      const refused = yield* client.runs
        .fire({ payload: {} })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("CanaryCannotSend");
      expect(refused.message).toBe(
        "Acme could not read its routing from the service's API: The service is unavailable. Nothing was sent.",
      );
      expect((yield* client.report.events({ query: {} })).events).toHaveLength(
        0,
      );
    }),
);

it.effect(
  "a receiver answers an attempt for no event it knows 404, and keeps nothing",
  () =>
    Effect.gen(function* () {
      const acme = yield* served;
      // Named with its own token, as Acme would name it: still no event.
      const id = "20261130T1200Z-steady-00";
      const response = yield* acme.fetch("/hooks/steady", {
        method: "POST",
        headers: {
          "x-acme-event": id,
          "x-acme-token": yield* Signing.eventToken(signingSecret, id).pipe(
            Effect.provide(CryptoAtOnce),
          ),
        },
        body: "hello",
      });
      expect(response.status).toBe(404);
      const unnamed = yield* acme.fetch("/hooks/steady", {
        method: "POST",
        body: "hello",
      });
      expect(unnamed.status).toBe(404);
      const client = yield* acme.client(reportToken);
      expect((yield* client.report.events({ query: {} })).events).toHaveLength(
        0,
      );
    }),
);
