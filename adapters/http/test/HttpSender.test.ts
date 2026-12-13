/**
 * The sender against a real HTTP server on this machine: what it puts on the
 * wire, and how each way a send can end is reported, a connection refused
 * and one cut off each in words of its own (as `dh listen` runs it, on Bun;
 * the dispatcher's workerd says neither, a known gap in
 * `test/integration/deliver.test.ts`). How long it waits is
 * tested on the test's clock, against a destination that answers when told.
 */
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { createServer, type Server as NetServer } from "node:net";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { it } from "@durablehooks/testing/it";
import {
  maxResponseExcerptBytes,
  maxResponseHeaders,
  succeeded,
  TimedOut,
} from "@durablehooks/delivery/domain/Attempt";
import { Duration, Effect, Fiber, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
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
      const redirect = /^\/redirect\/(\d+)$/.exec(url.pathname);
      if (redirect !== null) {
        return new Response(null, {
          status: Number(redirect[1]),
          headers: { location: "/hook" },
        });
      }
      switch (url.pathname) {
        case "/stall":
          // Answers, sends the start of a body, and never finishes it.
          return new Response(
            new ReadableStream({
              start: (controller) => {
                controller.enqueue(new TextEncoder().encode("partial"));
              },
            }),
            { headers: { "content-type": "text/plain" } },
          );
        case "/error":
          return new Response("no thanks", { status: 500 });
        case "/large":
          return new Response("x".repeat(maxResponseExcerptBytes * 3));
        case "/cookie":
          return new Response("ok", {
            headers: {
              "x-request-id": "9f1c2a7e",
              "set-cookie": "session=secret; HttpOnly",
            },
          });
        case "/many": {
          const headers = new Headers();
          for (let i = 0; i < maxResponseHeaders + 10; i++) {
            headers.set(`x-many-${String(i).padStart(2, "0")}`, "v");
          }
          return new Response("ok", { headers });
        }
        default:
          return new Response('{"ok":true}', {
            headers: { "content-type": "application/json" },
          });
      }
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

/**
 * A destination that takes the connection and hangs up as the request
 * arrives, before any answer: an app that crashed mid-request.
 */
let dropper: { readonly port: number; readonly server: NetServer };

beforeAll(async () => {
  const listening = createServer((socket) => {
    socket.on("data", () => socket.destroy());
  });
  await new Promise<void>((resolve) => listening.listen(0, resolve));
  const address = listening.address();
  if (address === null || typeof address === "string") {
    throw new Error("the dropping destination has no port");
  }
  dropper = { port: address.port, server: listening };
});

afterAll(() => {
  dropper.server.close();
});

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

/**
 * A destination that answers 200 at once, sends the start of its body, and
 * never the rest.
 */
const answersWithSlowBody = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          new ReadableStream({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode("start"));
            },
          }),
        ),
      ),
    ),
  ),
);

/**
 * A destination that answers, sends part of its body and hangs up. Faked
 * rather than served: whether fetch hands over the bytes that came before a
 * real socket closed depends on timing, and the test must not.
 */
const breaksOff = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          new ReadableStream({
            pull: (controller) => {
              controller.enqueue(new TextEncoder().encode("partial"));
              controller.error(new Error("connection reset"));
            },
          }),
        ),
      ),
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

        const sent = yield* HttpSender.send(job("/hook"));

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
        const sent = yield* HttpSender.send(job("/error"));

        expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 500 });
        expect(
          sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
        ).toBe("no thanks");
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("keeps only the start of a large response", () =>
    Effect.gen(function* () {
      const sent = yield* HttpSender.send(job("/large"));

      expect(
        sent.outcome._tag === "Responded" &&
          sent.outcome.bodyExcerpt.byteLength,
      ).toBe(maxResponseExcerptBytes);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live(
    "keeps the response's headers, and a cookie it sets by name only",
    () =>
      Effect.gen(function* () {
        const sent = yield* HttpSender.send(job("/cookie"));

        const kept =
          sent.outcome._tag === "Responded" ? sent.outcome.headers : undefined;
        expect(kept?.cut).toBe(false);
        expect(kept?.headers).toContainEqual({
          name: "x-request-id",
          value: "9f1c2a7e",
        });
        expect(kept?.headers).toContainEqual({
          name: "set-cookie",
          value: null,
        });
        expect(JSON.stringify(kept)).not.toContain("secret");
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("keeps at most fifty of a response's headers", () =>
    Effect.gen(function* () {
      const sent = yield* HttpSender.send(job("/many"));

      const kept =
        sent.outcome._tag === "Responded" ? sent.outcome.headers : undefined;
      expect(kept?.headers).toHaveLength(maxResponseHeaders);
      expect(kept?.cut).toBe(true);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("sends no body with GET", () =>
    Effect.gen(function* () {
      seen = [];

      const sent = yield* HttpSender.send(job("/hook", { method: "GET" }));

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

  it.effect(
    "a nested socket code selects the reason without copying arbitrary error text",
    () =>
      Effect.gen(function* () {
        const marker = "private)tail'\u001b[31m";
        const cause = new Error(marker, {
          cause: { code: "ECONNREFUSED", message: marker },
        });
        const sent = yield* HttpSender.send(job("/hook")).pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            Object.assign(() => Promise.reject(cause), {
              preconnect: fetch.preconnect,
            }),
          ),
        );
        expect(sent.outcome._tag).toBe("Unreachable");
        if (sent.outcome._tag === "Unreachable") {
          expect(sent.outcome.reason).toMatch(/refused/i);
          expect(sent.outcome.reason).not.toContain("private");
        }
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.effect("an invalid destination URL is never repeated", () =>
    Effect.gen(function* () {
      const sent = yield* HttpSender.send(
        job("/hook", { url: "http://name:private@bad host/hook?key=private" }),
      );
      expect(sent.outcome).toMatchObject({
        _tag: "Unreachable",
        reason: "Invalid destination URL.",
      });
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("reports a destination that cannot be reached", () =>
    Effect.gen(function* () {
      // Port 1 is reserved and nothing listens on it.
      const sent = yield* HttpSender.send(
        job("/hook", {
          url: "http://localhost:1/hook?label=left)synthetic_tail_131#frag",
        }),
      );

      expect(sent.outcome._tag).toBe("Unreachable");
      // The request, and what went wrong with it.
      const reason =
        sent.outcome._tag === "Unreachable" ? sent.outcome.reason : "";
      expect(reason).not.toContain("synthetic_tail_131");
      // In words a person tells apart from a connection cut off.
      expect(reason).toMatch(/refused/i);
      expect(reason).not.toMatch(/closed|reset/i);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live(
    "says a destination that hung up before answering closed the connection",
    () =>
      Effect.gen(function* () {
        const sent = yield* HttpSender.send(
          job("/hook", { url: `http://localhost:${dropper.port}/hook` }),
        );

        expect(sent.outcome._tag).toBe("Unreachable");
        const reason =
          sent.outcome._tag === "Unreachable" ? sent.outcome.reason : "";

        // In words a person tells apart from a port nothing listens on.
        expect(reason).toMatch(/closed|reset|hung up|ended/i);
        expect(reason).not.toMatch(/refused/i);
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.live("says when a destination's name does not resolve", () =>
    Effect.gen(function* () {
      // `.invalid` is reserved never to resolve.
      const sent = yield* HttpSender.send(
        job("/hook", { url: "http://durablehooks.invalid/hook" }),
      );

      expect(sent.outcome._tag).toBe("Unreachable");
      expect(
        sent.outcome._tag === "Unreachable" ? sent.outcome.reason : "",
      ).toMatch(/ENOTFOUND|not found|resolve/i);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  for (const status of [301, 302, 307]) {
    it.live(
      `does not follow a ${status}: the redirect is the answer, and not a success`,
      () =>
        Effect.gen(function* () {
          seen = [];

          const sent = yield* HttpSender.send(job(`/redirect/${status}`));

          expect(sent.outcome).toMatchObject({ _tag: "Responded", status });
          expect(succeeded(sent.outcome)).toBe(false);
          // Only the request the sender made reached the destination: no
          // second one, bodiless, to where it pointed.
          expect(seen.map((request) => request.path)).toEqual([
            `/redirect/${status}`,
          ]);
          expect(seen[0]?.method).toBe("POST");
        }).pipe(Effect.provide(FetchHttpClient.layer)),
    );
  }

  it.live(
    "keeps the answer of a destination whose body stalls, with what of it arrived",
    () =>
      Effect.gen(function* () {
        const sent = yield* HttpSender.send(
          job("/stall", { timeoutSeconds: 1 }),
        );

        expect(sent.outcome).toMatchObject({
          _tag: "Responded",
          status: 200,
          contentType: "text/plain",
        });
        expect(
          sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
        ).toBe("partial");
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  );

  it.effect("keeps what arrived of a body that breaks off", () =>
    Effect.gen(function* () {
      const sent = yield* HttpSender.send(job("/hook"));

      expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
      expect(
        sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
      ).toBe("partial");
    }).pipe(Effect.provide(breaksOff)),
  );

  it.effect(
    "times the answer alone: a body slower than the timeout keeps the answer",
    () =>
      Effect.gen(function* () {
        const fiber = yield* HttpSender.send(
          job("/hook", { timeoutSeconds: 1 }),
        ).pipe(Effect.provide(answersWithSlowBody), Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* TestClock.adjust(HttpSender.excerptWait);
        const sent = yield* Fiber.join(fiber);

        expect(sent.outcome).toMatchObject({ _tag: "Responded", status: 200 });
        expect(
          sent.outcome._tag === "Responded" && text(sent.outcome.bodyExcerpt),
        ).toBe("start");
      }),
  );
});
