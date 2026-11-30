/**
 * The service over HTTP, against a server that answers its headers and
 * then never finishes its body: the call still ends at its deadline, with
 * the status it was given, and a webhook's send ends too.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Fiber, Layer } from "effect";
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
    }).pipe(Effect.provide(stalling(200))),
);
