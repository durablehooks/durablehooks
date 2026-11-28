/**
 * The sender against a real HTTP server on this machine: what it puts on the
 * wire, and how each way a send can end is reported. How long it waits is
 * tested on the test's clock, against a destination that answers when told.
 *
 * The server is on `localhost`, which the default policy refuses, so most
 * tests send under `anyDestination`, as a local stack does; the policy's
 * own tests send under the others.
 */
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { DispatchJob } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { it } from "@durablehooks/testing/it";
import {
  maxResponseExcerptBytes,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import { Duration, Effect, Fiber, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import {
  anyDestination,
  Exception,
  PublicDestinations,
  publicOnly,
} from "@durablehooks/routing/domain/DestinationPolicy";
import * as HttpSender from "../src/HttpSender.ts";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Array<Seen> = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname,
        headers: Object.fromEntries(request.headers),
        body: new Uint8Array(await request.arrayBuffer()),
      });
      switch (url.pathname) {
        case "/error":
          return new Response("no thanks", { status: 500 });
        case "/moved":
          return new Response(null, {
            status: 302,
            headers: { location: "/moved-to" },
          });
        case "/large":
          return new Response("x".repeat(maxResponseExcerptBytes * 3));
        default:
          return new Response('{"ok":true}', {
            headers: { "content-type": "application/json" },
          });
      }
    },
  });
});

afterAll(() => server.stop(true));

const job = (path: string, overrides: Partial<DispatchJob> = {}) =>
  new DispatchJob({
    deliveryId: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    url: `http://localhost:${server.port}${path}`,
    method: "POST",
    headers: {
      "content-type": "application/webhook+json",
      "stripe-signature": "t=1,v1=abc",
    },
    body: new Uint8Array([123, 0, 255, 254, 125]),
    timeoutSeconds: 30,
    ...overrides,
  });

/** A destination that answers 200 after this long, on the test's clock. */
const answersAfter = (delay: Duration.Duration) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sleep(delay).pipe(
        Effect.as(HttpClientResponse.fromWeb(request, new Response("ok"))),
      ),
    ),
  );

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("HttpSender", () => {
  it.live(
    "sends the method, headers and exact body, and reports the answer",
    () =>
      Effect.gen(function* () {
        seen = [];

        const sent = yield* HttpSender.send(job("/hook"), anyDestination);

        expect(sent.outcome).toMatchObject({
          _tag: "Responded",
          status: 200,
          contentType: "application/json",
        });
        expect(
          sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
        ).toBe('{"ok":true}');
        expect(sent.durationMillis).toBeGreaterThanOrEqual(0);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.method).toBe("POST");
        expect(seen[0]?.path).toBe("/hook");
        expect(seen[0]?.body).toEqual(new Uint8Array([123, 0, 255, 254, 125]));
        expect(seen[0]?.headers["content-type"]).toBe(
          "application/webhook+json",
        );
        expect(seen[0]?.headers["stripe-signature"]).toBe("t=1,v1=abc");
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live(
    "reports an error status as an answer, with the start of its body",
    () =>
      Effect.gen(function* () {
        const sent = yield* HttpSender.send(job("/error"), anyDestination);

        expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 500 });
        expect(
          sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
        ).toBe("no thanks");
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("keeps only the start of a large response", () =>
    Effect.gen(function* () {
      const sent = yield* HttpSender.send(job("/large"), anyDestination);

      expect(
        sent.outcome._tag === "Responded" &&
          sent.outcome.bodyExcerpt.byteLength,
      ).toBe(maxResponseExcerptBytes);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("sends no body with GET", () =>
    Effect.gen(function* () {
      seen = [];

      const sent = yield* HttpSender.send(
        job("/hook", { method: "GET" }),
        anyDestination,
      );

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
      expect(seen[0]?.method).toBe("GET");
      expect(seen[0]?.body.byteLength).toBe(0);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.effect(
    "gives a destination as long as the delivery's timeout, and no longer",
    () =>
      Effect.gen(function* () {
        const fiber = yield* HttpSender.send(
          job("/never", { timeoutSeconds: 5 }),
          anyDestination,
        ).pipe(
          Effect.provide(answersAfter(Duration.hours(1))),
          Effect.forkChild,
        );
        yield* TestClock.adjust("4999 millis");
        const early = fiber.pollUnsafe();
        yield* TestClock.adjust("1 millis");
        const sent = yield* Fiber.join(fiber);

        expect(early).toBeUndefined();
        expect(sent.outcome).toEqual(new TimedOut({ afterMillis: 5_000 }));
        expect(sent.durationMillis).toBe(5_000);
      }),
  );

  it.effect("keeps an answer that comes just inside the timeout", () =>
    Effect.gen(function* () {
      const fiber = yield* HttpSender.send(
        job("/hook", { timeoutSeconds: 1 }),
        anyDestination,
      ).pipe(
        Effect.provide(answersAfter(Duration.millis(999))),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      const sent = yield* Fiber.join(fiber);

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
      expect(sent.durationMillis).toBe(999);
    }),
  );

  it.live("reports a destination that cannot be reached", () =>
    Effect.gen(function* () {
      // Port 1 is reserved and nothing listens on it.
      const sent = yield* HttpSender.send(
        job("/hook", { url: "http://localhost:1/hook" }),
        anyDestination,
      );

      expect(sent.outcome._tag).toBe("Unreachable");
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("records a redirect as the answer, and does not follow it", () =>
    Effect.gen(function* () {
      seen = [];

      const sent = yield* HttpSender.send(job("/moved"), anyDestination);

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 302 });
      expect(seen.map((request) => request.path)).toEqual(["/moved"]);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});

describe("HttpSender under a destination policy", () => {
  it.live("sends nothing to a refused destination, and reports why", () =>
    Effect.gen(function* () {
      seen = [];

      const sent = yield* HttpSender.send(job("/hook"), publicOnly);

      expect(sent.outcome).toEqual(
        new Unreachable({
          reason: `refused to send to http://localhost:${server.port}/hook: localhost is a name for this machine, and this stack sends only to public addresses`,
        }),
      );
      expect(sent.durationMillis).toBeGreaterThanOrEqual(0);
      expect(seen).toHaveLength(0);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("sends to a host and port excepted from the restriction", () =>
    Effect.gen(function* () {
      seen = [];
      const policy = new PublicDestinations({
        exceptions: [
          new Exception({ host: "localhost", port: server.port ?? 0 }),
        ],
      });

      const sent = yield* HttpSender.send(job("/hook"), policy);

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
      expect(seen).toHaveLength(1);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("refuses the same host on a port the exception does not name", () =>
    Effect.gen(function* () {
      seen = [];
      const policy = new PublicDestinations({
        exceptions: [
          new Exception({ host: "localhost", port: (server.port ?? 0) + 1 }),
        ],
      });

      const sent = yield* HttpSender.send(job("/hook"), policy);

      expect(sent.outcome._tag).toBe("Unreachable");
      expect(seen).toHaveLength(0);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("sends anywhere under anyDestination", () =>
    Effect.gen(function* () {
      seen = [];

      const sent = yield* HttpSender.send(job("/hook"), anyDestination);

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
      expect(seen).toHaveLength(1);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
});
