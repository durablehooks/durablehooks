/**
 * Posting an alert to a webhook, against a real server on this machine:
 * the JSON as Slack takes it, a 2xx posted, a 5xx or 429 tried again, a
 * 4xx or a redirect refused (and the redirect not followed), and no
 * failure that says the address.
 */
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { WebhookPoster } from "@durablehooks/alerts/application/WebhookPoster";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import * as AlertWebhookHttp from "../src/AlertWebhookHttp.ts";

let server: ReturnType<typeof Bun.serve>;
const seen: Array<{ path: string; type: string | null; body: string }> = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      seen.push({
        path,
        type: request.headers.get("content-type"),
        body: await request.text(),
      });
      const status = Number(path.slice(1));
      return status === 302
        ? new Response(null, { status, headers: { location: "/200" } })
        : new Response("ok", { status });
    },
  });
});

afterAll(() => server.stop(true));

const Poster = AlertWebhookHttp.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const post = (path: string) =>
  Effect.flatMap(Effect.service(WebhookPoster), (poster) =>
    poster.post(Redacted.make(`${server.url.origin}${path}`), {
      text: "billing is failing",
      blocks: [],
    }),
  ).pipe(Effect.provide(Poster));

describe("AlertWebhookHttp", () => {
  it.live("posts the alert's JSON", () =>
    Effect.gen(function* () {
      seen.length = 0;
      yield* post("/200");
      expect(seen).toEqual([
        {
          path: "/200",
          type: "application/json; charset=utf-8",
          body: '{"text":"billing is failing","blocks":[]}',
        },
      ]);
    }),
  );

  it.live(
    "tries again on a 5xx or a 429, and refuses on a 4xx or a redirect it does not follow",
    () =>
      Effect.gen(function* () {
        seen.length = 0;
        for (const [path, tag] of [
          ["/503", "NotSentNow"],
          ["/429", "NotSentNow"],
          ["/404", "Refused"],
          ["/302", "Refused"],
        ] as const) {
          const failed = yield* post(path).pipe(Effect.flip);
          expect([path, failed._tag]).toEqual([path, tag]);
          expect(failed.reason).not.toContain(server.url.origin);
        }
        expect(seen.map((one) => one.path)).toEqual([
          "/503",
          "/429",
          "/404",
          "/302",
        ]);
      }),
  );

  it.live("an address nothing answers at is tried again, and not said", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.flatMap(
        Effect.service(WebhookPoster),
        (poster) =>
          poster.post(Redacted.make("http://127.0.0.1:1/secret-path"), {
            text: "x",
            blocks: [],
          }),
      ).pipe(Effect.provide(Poster), Effect.flip);
      expect(failed._tag).toBe("NotSentNow");
      expect(JSON.stringify(failed)).not.toContain("secret-path");
    }),
  );
});
