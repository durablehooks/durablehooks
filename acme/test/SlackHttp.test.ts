/**
 * Posting to Slack, against a local server standing in for its incoming
 * webhook: the message is posted as `{ text }`; a 5xx or a 429 may be
 * tried again, another 4xx not; and no failure repeats the webhook's
 * address. With no webhook, nothing is posted.
 */
import { afterAll, describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import * as SlackHttp from "../src/adapters/SlackHttp.ts";
import { Slack, SlackError } from "../src/application/Slack.ts";

const received: Array<{ readonly path: string; readonly body: unknown }> = [];

/** Answers each path's status: `/ok` 200, `/busy` 429, `/gone` 404, `/broken` 500. */
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const path = new URL(request.url).pathname;
    received.push({ path, body: await request.json() });
    const status =
      { "/ok": 200, "/busy": 429, "/gone": 404, "/broken": 500 }[path] ?? 400;
    return new Response(status === 404 ? "no_service" : "ok", { status });
  },
});
afterAll(() => server.stop(true));

const at = (path: string) => `http://127.0.0.1:${server.port}${path}`;

const slackAt = (webhook: string | null) =>
  SlackHttp.layer(webhook === null ? null : Redacted.make(webhook)).pipe(
    Layer.provide(FetchHttpClient.layer),
  );

const post = (text: string) =>
  Effect.flatMap(Slack, (slack) => slack.post({ text }));

describe("SlackHttp", () => {
  it.live("posts the message as its text", () =>
    Effect.gen(function* () {
      expect(yield* post("Acme: hello")).toBe("posted");
      expect(received.at(-1)).toEqual({
        path: "/ok",
        body: { text: "Acme: hello" },
      });
    }).pipe(Effect.provide(slackAt(at("/ok")))),
  );

  it.live("sorts what Slack answers, and never repeats the address", () =>
    Effect.gen(function* () {
      const failure = (path: string) =>
        post("x").pipe(Effect.provide(slackAt(at(path))), Effect.flip);
      const busy = yield* failure("/busy");
      expect(busy).toEqual(
        new SlackError({
          status: 429,
          again: true,
          message: "Slack asked to slow down",
        }),
      );
      expect((yield* failure("/broken")).again).toBe(true);
      const gone = yield* failure("/gone");
      expect(gone.again).toBe(false);
      expect(gone.message).toBe("Slack refused it: no_service");
      const unreachable = yield* post("x").pipe(
        Effect.provide(slackAt("http://127.0.0.1:1/services/secret")),
        Effect.flip,
      );
      expect(unreachable.again).toBe(true);
      for (const error of [busy, gone, unreachable]) {
        expect(JSON.stringify(error)).not.toContain("127.0.0.1");
        expect(JSON.stringify(error)).not.toContain("secret");
      }
    }),
  );

  it.live("with no webhook, posts nothing, and says so", () =>
    Effect.gen(function* () {
      const before = received.length;
      expect(yield* post("not posted")).toBe("disabled");
      expect(received.length).toBe(before);
    }).pipe(Effect.provide(slackAt(null))),
  );
});
