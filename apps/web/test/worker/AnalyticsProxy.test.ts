/**
 * What the web Worker passes on to PostHog for the dashboard's analytics,
 * and what it answers: only events, only their bodies, nothing that says
 * who sent them, and nothing of PostHog's headers back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Config, ConfigProvider, Effect, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Analytics from "../../src/Analytics.ts";
import * as AnalyticsProxy from "../../src/worker/AnalyticsProxy.ts";

const host = "https://eu.i.posthog.com";

/** What a browser sends: the session cookie comes with it, uninvited. */
const sent = (
  overrides: Partial<Parameters<typeof AnalyticsProxy.plan>[1]> = {},
) => ({
  method: "POST",
  path: `${Analytics.path}/e/`,
  search: "?compression=gzip-js&ver=1.455.4",
  headers: {
    "content-type": "text/plain",
    "content-length": "42",
    cookie: "better-auth.session_token=secret",
    authorization: "Bearer dh_live_secret",
    "cf-connecting-ip": "203.0.113.7",
    "x-forwarded-for": "203.0.113.7",
    "x-real-ip": "203.0.113.7",
    "user-agent": "Mozilla/5.0",
    origin: "https://durablehooks.test",
    referer: "https://durablehooks.test/app/device?user_code=ABCD",
  },
  ...overrides,
});

describe("the settings", () => {
  const read = <A>(config: Config.Config<A>, env: Record<string, string>) =>
    Effect.gen(function* () {
      return yield* config;
    }).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown(env),
      ),
    );

  it.effect(
    "are off with no key, or an empty one, as GitHub passes unset",
    () =>
      Effect.gen(function* () {
        expect(yield* read(Analytics.key, {})).toEqual(Option.none());
        expect(
          yield* read(Analytics.key, {
            DURABLEHOOKS_POSTHOG_KEY: " ",
          }),
        ).toEqual(Option.none());
        expect(
          yield* read(Analytics.key, {
            DURABLEHOOKS_POSTHOG_KEY: "phc_x",
          }),
        ).toEqual(Option.some("phc_x"));
      }),
  );

  it.effect("send to the EU unless told another host", () =>
    Effect.gen(function* () {
      expect(yield* read(Analytics.host, {})).toBe("https://eu.i.posthog.com");
      expect(
        yield* read(Analytics.host, {
          DURABLEHOOKS_POSTHOG_HOST: "",
        }),
      ).toBe("https://eu.i.posthog.com");
      expect(
        yield* read(Analytics.host, {
          DURABLEHOOKS_POSTHOG_HOST: "https://us.i.posthog.com",
        }),
      ).toBe("https://us.i.posthog.com");
    }),
  );
});

describe("the analytics path", () => {
  test("is the proxy's, and no other", () => {
    expect(AnalyticsProxy.isProxied(Analytics.path)).toBe(true);
    expect(AnalyticsProxy.isProxied(`${Analytics.path}/e/`)).toBe(true);
    expect(AnalyticsProxy.isProxied(`${Analytics.path}x`)).toBe(false);
    expect(AnalyticsProxy.isProxied("/v1/e/")).toBe(false);
  });

  test("is none of the API's, and names nothing a blocker looks for", () => {
    for (const word of ["analytics", "tracking", "posthog", "ingest"]) {
      expect(Analytics.path).not.toContain(word);
    }
    expect(Analytics.path.startsWith("/v1")).toBe(false);
    expect(Analytics.path.startsWith("/api")).toBe(false);
    expect(Analytics.path.startsWith("/app")).toBe(false);
    expect(Analytics.path.startsWith("/assets")).toBe(false);
  });
});

describe("what is passed on", () => {
  test("is the event's body to PostHog's ingest path, with its query", () => {
    const plan = AnalyticsProxy.plan(host, sent());
    expect(plan).toEqual({
      _tag: "Pass",
      url: "https://eu.i.posthog.com/e/?compression=gzip-js&ver=1.455.4",
      headers: { "content-type": "text/plain" },
    });
  });

  test("carries no cookie, credential, address or anything else of the caller", () => {
    const plan = AnalyticsProxy.plan(host, sent());
    expect(plan._tag).toBe("Pass");
    const headers = plan._tag === "Pass" ? Object.keys(plan.headers) : [];
    for (const name of [
      "cookie",
      "authorization",
      "cf-connecting-ip",
      "x-forwarded-for",
      "x-real-ip",
      "user-agent",
      "origin",
      "referer",
    ]) {
      expect(headers).not.toContain(name);
    }
  });

  test("is only a POST", () => {
    for (const method of ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]) {
      const plan = AnalyticsProxy.plan(host, sent({ method }));
      expect(plan._tag === "Refuse" && plan.reply.status).toBe(405);
      expect(plan._tag === "Refuse" && plan.reply.headers["allow"]).toBe(
        "POST",
      );
    }
  });

  test("is only to the ingest paths: the rest of PostHog's API is not here", () => {
    for (const path of [
      Analytics.path,
      `${Analytics.path}/`,
      `${Analytics.path}/flags/`,
      `${Analytics.path}/decide/`,
      `${Analytics.path}/api/projects/1/`,
      `${Analytics.path}/static/array.js`,
      `${Analytics.path}/e/../api/`,
    ]) {
      const plan = AnalyticsProxy.plan(host, sent({ path }));
      expect(plan._tag === "Refuse" && plan.reply.status).toBe(404);
    }
    expect(
      AnalyticsProxy.plan(host, sent({ path: `${Analytics.path}/i/v0/e/` }))
        ._tag,
    ).toBe("Pass");
  });

  test("is never too large", () => {
    const plan = AnalyticsProxy.plan(
      host,
      sent({
        headers: {
          "content-type": "text/plain",
          "content-length": String(AnalyticsProxy.maxBody + 1),
        },
      }),
    );
    expect(plan._tag === "Refuse" && plan.reply.status).toBe(413);
  });
});

describe("what comes back", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** A request whose body arrives in the chunks given. */
  const request = (
    chunks: ReadonlyArray<Uint8Array> = [new Uint8Array(8)],
    overrides: Parameters<typeof sent>[0] = {},
  ) => ({
    ...sent(overrides),
    body: Stream.fromIterable(chunks),
  });

  it.effect(
    "is a status of this origin's own, and nothing of PostHog's answer",
    () =>
      Effect.gen(function* () {
        const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
        globalThis.fetch = ((url: string, init?: RequestInit) => {
          calls.push({ url, init });
          return Promise.resolve(
            new Response('{"status":1}', {
              status: 200,
              headers: {
                "content-type": "application/json",
                "set-cookie": "ph=1; Path=/",
                "access-control-allow-origin": "*",
              },
            }),
          );
        }) as typeof fetch;

        const reply = yield* AnalyticsProxy.pass(host, request());

        expect(reply.status).toBe(200);
        // Not PostHog's body or its type: neither is served from here.
        expect(reply.body).toBeNull();
        expect(reply.headers["content-type"]).toBeUndefined();
        expect(reply.headers["set-cookie"]).toBeUndefined();
        expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
        expect(reply.headers["cache-control"]).toBe("no-store");
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe(
          "https://eu.i.posthog.com/e/?compression=gzip-js&ver=1.455.4",
        );
        expect(calls[0]?.init?.method).toBe("POST");
        expect(calls[0]?.init?.headers).toEqual({
          "content-type": "text/plain",
        });
      }),
  );

  it.effect("is a refusal, with nothing sent, for what is not passed on", () =>
    Effect.gen(function* () {
      let called = false;
      globalThis.fetch = (() => {
        called = true;
        return Promise.resolve(new Response());
      }) as unknown as typeof fetch;

      const reply = yield* AnalyticsProxy.pass(host, {
        ...request(),
        method: "GET",
      });

      expect(reply.status).toBe(405);
      expect(called).toBe(false);
    }),
  );

  it.effect("never serves a document PostHog's host answered with", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response("<script>alert(1)</script>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        )) as unknown as typeof fetch;

      const reply = yield* AnalyticsProxy.pass(host, request());

      expect(reply.status).toBe(200);
      expect(reply.body).toBeNull();
      expect(reply.headers["content-type"]).toBeUndefined();
    }),
  );

  test("is accepted, refused as PostHog refused it, or failed", () => {
    expect(AnalyticsProxy.statusFor(204)).toBe(200);
    expect(AnalyticsProxy.statusFor(400)).toBe(400);
    expect(AnalyticsProxy.statusFor(429)).toBe(429);
    expect(AnalyticsProxy.statusFor(503)).toBe(503);
    // A redirect is not followed, and is nothing a caller can act on.
    expect(AnalyticsProxy.statusFor(302)).toBe(502);
  });

  it.effect(
    "is a 413 for a body larger than it said, read no further than the limit",
    () =>
      Effect.gen(function* () {
        let called = false;
        globalThis.fetch = (() => {
          called = true;
          return Promise.resolve(new Response());
        }) as unknown as typeof fetch;
        // No length declared, as a chunked request has none, and far more
        // sent than the limit: a megabyte each time the reader asks, as a
        // request's own body is read.
        let asked = 0;
        let cancelled = false;
        const megabyte = new Uint8Array(1024 * 1024);
        const endless = Stream.fromReadableStream({
          evaluate: () =>
            new ReadableStream<Uint8Array>(
              {
                pull: (controller) => {
                  asked++;
                  if (asked > 64) {
                    controller.close();
                  } else {
                    controller.enqueue(megabyte);
                  }
                },
                cancel: () => {
                  cancelled = true;
                },
              },
              // Nothing read ahead of the reader.
              { highWaterMark: 0 },
            ),
          onError: (error) => error,
        });

        const reply = yield* AnalyticsProxy.pass(host, {
          ...sent({ headers: { "content-type": "text/plain" } }),
          body: endless,
        });

        expect(reply.status).toBe(413);
        expect(called).toBe(false);
        // The limit is a megabyte: the second chunk is past it, the rest
        // are never asked for, and the sender is told to stop.
        expect(asked).toBeLessThan(8);
        expect(cancelled).toBe(true);
      }),
  );

  it.effect("sends on a body that came in several chunks, whole", () =>
    Effect.gen(function* () {
      let sentOn: Uint8Array | undefined;
      globalThis.fetch = ((_: string, init?: RequestInit) => {
        sentOn = init?.body as Uint8Array;
        return Promise.resolve(new Response('{"status":1}'));
      }) as unknown as typeof fetch;

      const reply = yield* AnalyticsProxy.pass(
        host,
        request([new Uint8Array([1, 2]), new Uint8Array([3])]),
      );

      expect(reply.status).toBe(200);
      expect(Array.from(sentOn ?? [])).toEqual([1, 2, 3]);
    }),
  );

  it.effect("is a 503 when PostHog does not answer in time", () =>
    Effect.gen(function* () {
      globalThis.fetch = ((_: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        })) as unknown as typeof fetch;

      const fiber = yield* Effect.forkChild(
        AnalyticsProxy.pass(host, request()),
      );
      yield* TestClock.adjust(AnalyticsProxy.timeout);
      const reply = yield* Fiber.join(fiber);

      expect(reply.status).toBe(503);
      expect(reply.headers["retry-after"]).toBeDefined();
    }),
  );

  it.effect("is a 503 when PostHog cannot be reached", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.reject(new TypeError("network"))) as unknown as typeof fetch;
      const reply = yield* AnalyticsProxy.pass(host, request());
      expect(reply.status).toBe(503);
    }),
  );
});
