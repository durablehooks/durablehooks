/**
 * The service over HTTP, against a server that answers its headers and
 * then never finishes its body: the call still ends at its deadline, with
 * the status it was given, and a webhook's send ends too. A replay
 * answered 2xx is accepted whatever its body does, and ingest's 200 says
 * whether its answer was cut off or came whole and wrong. Only a 200 names
 * a request, whatever another status's body holds, and a 401, which holds
 * the one it names. A destination's signing secret is read as a secret.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Fiber, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import * as ServiceHttp from "../src/adapters/ServiceHttp.ts";
import { Service } from "../src/application/Service.ts";
import { settingsLayer } from "./support.ts";

/** Answers every request `status`, with a body that never ends. */
const stalling = (status: number) =>
  ServiceHttp.layer.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, (() =>
        Promise.resolve(
          new Response(new ReadableStream({ start: () => {} }), {
            status,
            headers: { "content-type": "application/json" },
          }),
        )) as unknown as typeof globalThis.fetch),
    ),
    Layer.provide(settingsLayer()),
  );

/** Answers every request `status` (200 unless given), with this body, whole. */
const answering = (body: string, status = 200) =>
  ServiceHttp.layer.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, (() =>
        Promise.resolve(
          new Response(body, {
            status,
            headers: { "content-type": "application/json" },
          }),
        )) as unknown as typeof globalThis.fetch),
    ),
    Layer.provide(settingsLayer()),
  );

/** Never answers at all. */
const silent = ServiceHttp.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(
    Layer.succeed(
      FetchHttpClient.Fetch,
      (() =>
        new Promise<Response>(() => {})) as unknown as typeof globalThis.fetch,
    ),
  ),
  Layer.provide(settingsLayer()),
);

/** Runs `effect` past the deadline of the service's calls. */
const pastDeadline = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* TestClock.adjust("21 seconds");
    return yield* Fiber.join(fiber);
  });

it.effect(
  "a body that never ends fails the call at its deadline, with the status that came",
  () =>
    Effect.gen(function* () {
      const service = yield* Service;
      const error = yield* pastDeadline(Effect.flip(service.routing));
      expect(error._tag).toBe("ServiceError");
      expect(error.status).toBe(200);
      expect(error.message).toContain("did not finish");
      const refused = yield* pastDeadline(Effect.flip(service.ingestOrigin));
      expect(refused.status).toBe(200);
    }).pipe(Effect.provide(stalling(200))),
);

it.effect("a refusal whose body never ends keeps its status too", () =>
  Effect.gen(function* () {
    const service = yield* Service;
    const error = yield* pastDeadline(Effect.flip(service.replay("dlv_1")));
    expect(error.status).toBe(500);
  }).pipe(Effect.provide(stalling(500))),
);

it.effect("no answer at all fails at the deadline with no status", () =>
  Effect.gen(function* () {
    const service = yield* Service;
    const error = yield* pastDeadline(Effect.flip(service.routing));
    expect(error.status).toBeNull();
    const sent = yield* pastDeadline(
      service.send("https://in.example.test/in/x/steady", {
        headers: {},
        body: new Uint8Array(),
      }),
    );
    expect(sent.status).toBe(0);
  }).pipe(Effect.provide(silent)),
);

it.effect(
  "ingest answering and never finishing its body has still answered",
  () =>
    Effect.gen(function* () {
      const service = yield* Service;
      const sent = yield* pastDeadline(
        service.send("https://in.example.test/in/x/steady", {
          headers: {},
          body: new Uint8Array(),
        }),
      );
      expect(sent.status).toBe(200);
      expect(sent.requestId).toBeNull();
      // Cut off, not wrong: it may be the network's doing.
      expect(sent.answer).toBe("unreadable");
    }).pipe(Effect.provide(stalling(200))),
);

it.effect("a replay answered 2xx is accepted, whatever its body does", () =>
  Effect.gen(function* () {
    const service = yield* Service;
    const replayed = yield* service.replay("dlv_1").pipe(Effect.result);
    expect(replayed._tag).toBe("Success");
  }).pipe(Effect.provide(stalling(200))),
);

const webhook = { headers: {}, body: new Uint8Array() };

it.effect(
  "ingest's 200 with its request and deliveries is read; one with anything else is told apart",
  () =>
    Effect.gen(function* () {
      const read = yield* Effect.provide(
        Effect.flatMap(Service, (service) =>
          service.send("https://in.example.test/in/x/steady", webhook),
        ),
        answering('{"id":"req_1","deliveries":["dlv_1"]}'),
      );
      expect(read).toEqual({
        status: 200,
        error: null,
        answer: "read",
        requestId: "req_1",
        deliveryIds: ["dlv_1"],
      });
      for (const body of ['{"ok":true}', "stored"]) {
        const malformed = yield* Effect.provide(
          Effect.flatMap(Service, (service) =>
            service.send("https://in.example.test/in/x/steady", webhook),
          ),
          answering(body),
        );
        expect(malformed.status).toBe(200);
        expect(malformed.answer).toBe("malformed");
        expect(malformed.error).toBe(
          "its answer had no request id and deliveries",
        );
      }
    }),
);

it.effect(
  "a refusal whose body looks like a stored webhook's names no request",
  () =>
    Effect.gen(function* () {
      for (const status of [500, 503, 202]) {
        const refused = yield* Effect.provide(
          Effect.flatMap(Service, (service) =>
            service.send("https://in.example.test/in/x/steady", webhook),
          ),
          answering('{"id":"req_1","deliveries":["dlv_1"]}', status),
        );
        expect(refused).toEqual({
          status,
          error: `answered ${status}`,
          answer: "read",
          requestId: null,
          deliveryIds: null,
        });
      }
    }),
);

it.effect(
  "ingest's 401 names the request it stored and held, which the API is then asked of",
  () =>
    Effect.gen(function* () {
      const held = yield* Effect.provide(
        Effect.flatMap(Service, (service) =>
          service.send("https://in.example.test/in/x/forged", webhook),
        ),
        answering(
          '{"id":"req_9","error":"The webhook\'s signature could not be verified."}',
          401,
        ),
      );
      expect(held).toEqual({
        status: 401,
        error: "The webhook's signature could not be verified.",
        answer: "read",
        requestId: "req_9",
        deliveryIds: null,
      });
    }),
);

it.effect(
  "a destination's signing secret is read as a secret, and a request's verdict as the API says it",
  () =>
    Effect.gen(function* () {
      const secret = yield* Effect.provide(
        Effect.flatMap(Service, (service) =>
          service.destinationSecret("verified"),
        ),
        answering(
          '{"destination":"verified","secret":"whsec_abc","lastFour":"_abc","setAt":"2026-12-01T00:00:00.000Z","setBy":"key"}',
        ),
      );
      expect(Redacted.isRedacted(secret)).toBe(true);
      expect(Redacted.value(secret)).toBe("whsec_abc");
      const request = yield* Effect.provide(
        Effect.flatMap(Service, (service) => service.request("req_9")),
        answering(
          '{"id":"req_9","body":"e30=","verification":{"status":"failed","mode":"enforce","reason":"NoMatch","scheme":"stripe","check":{}}}',
        ),
      );
      expect(request.verification).toMatchObject({
        status: "failed",
        mode: "enforce",
        reason: "NoMatch",
      });
      // A service from before verdicts says nothing of one.
      const before = yield* Effect.provide(
        Effect.flatMap(Service, (service) => service.request("req_9")),
        answering('{"id":"req_9"}'),
      );
      expect(before.verification).toBeNull();
    }),
);

it.effect(
  "a destination's secret answered in a shape Acme cannot read is never quoted in the error",
  () =>
    Effect.gen(function* () {
      for (const body of [
        '{"secret":whsec_leaked}',
        '{"secret":["whsec_leaked"]}',
      ]) {
        const error = yield* Effect.provide(
          Effect.flip(
            Effect.flatMap(Service, (service) =>
              service.destinationSecret("verified"),
            ),
          ),
          answering(body),
        );
        expect(error.message).toContain("could not be read");
        expect(error.message).not.toContain("whsec_leaked");
      }
    }),
);

it.effect(
  "an endpoint a service from before does not have fails with its 404",
  () =>
    Effect.gen(function* () {
      const missing = yield* Effect.provide(
        Effect.flatMap(Service, (service) => Effect.flip(service.secrets)),
        answering('{"_tag":"RouteNotFound"}', 404),
      );
      expect(missing.status).toBe(404);
    }),
);
