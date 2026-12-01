/**
 * What the web Worker passes on to PostHog for the dashboard's analytics,
 * and what it answers: only events, only their bodies, nothing that says
 * who sent them, and nothing of PostHog's headers back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Config, ConfigProvider, Effect, Fiber, Option } from "effect";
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

  const request = (body = new ArrayBuffer(8)) => ({
    ...sent(),
    body: Effect.succeed(body),
  });

  it.effect(
    "is PostHog's status and body, under this origin's headers alone",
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
        expect(reply.body).toBe('{"status":1}');
        expect(reply.headers["content-type"]).toBe("application/json");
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

  it.effect("has no body when PostHog sent none", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(null, { status: 204 }),
        )) as unknown as typeof fetch;

      const reply = yield* AnalyticsProxy.pass(host, request());

      expect(reply.status).toBe(204);
      expect(reply.body).toBeNull();
    }),
  );

  it.effect("is a 413 for a body larger than it said", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.resolve(new Response())) as unknown as typeof fetch;
      const reply = yield* AnalyticsProxy.pass(
        host,
        request(new ArrayBuffer(AnalyticsProxy.maxBody + 1)),
      );
      expect(reply.status).toBe(413);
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
