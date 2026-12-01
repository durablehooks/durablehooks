/**
 * The Slack adapter against a server on this machine standing in for
 * Slack's incoming webhooks: what it posts, to which webhook each channel
 * goes, and how each answer is sorted, into posted, try again
 * (`SlackUnavailable`) or dropped (`SlackRejected`). And with no settings,
 * nothing is posted at all.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import type { Channel } from "@durablehooks/notices/domain/Channel";
import { Facts } from "@durablehooks/notices/domain/Facts";
import { SignedUp } from "@durablehooks/notices/domain/Notice";
import {
  Context,
  Section,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { messageOf } from "@durablehooks/notices/domain/Wording";
import { it } from "@durablehooks/testing/it";
import {
  DateTime,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Result,
} from "effect";
import { TestClock } from "effect/testing";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as SlackSettings from "../src/SlackSettings.ts";
import * as SlackWebhooks from "../src/SlackWebhooks.ts";

interface Seen {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Array<Seen> = [];

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push({
        path: url.pathname,
        headers: Object.fromEntries(request.headers),
        body: await request.json(),
      });
      switch (url.pathname) {
        case "/services/busy":
          return new Response("rate_limited", {
            status: 429,
            headers: { "retry-after": "30" },
          });
        case "/services/broken":
          return new Response("internal_error", { status: 503 });
        case "/services/revoked":
          return new Response("no_service", { status: 404 });
        case "/services/archived":
          return new Response(`channel_is_archived${"!".repeat(500)}`, {
            status: 410,
          });
        default:
          return new Response("ok");
      }
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

const webhook = (path: string) =>
  Redacted.make(new URL(`http://127.0.0.1:${server.port}${path}`));

const message = new SlackMessage({
  text: "New sign-up: ada@example.com",
  blocks: [
    new Section({ text: "New sign-up: ada@example.com" }),
    new Context({ elements: ["account `usr_1` · 2026-11-30 12:04 UTC"] }),
  ],
});

/** What a post failed with, or undefined if it succeeded. */
const failureOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : undefined;

/** Posts once to `channel`, with these webhooks, and says how it ended. */
const post = (
  settings: Option.Option<SlackSettings.Settings>,
  channel: Channel = "growth",
) =>
  Effect.gen(function* () {
    seen = [];
    const slack = yield* Slack;
    return yield* Effect.result(slack.post(channel, message));
  }).pipe(
    Effect.provide(SlackWebhooks.layer(settings)),
    Effect.provide(FetchHttpClient.layer),
  );

/** A Slack that takes the request and never answers. */
const neverAnswers = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make(() => Effect.never),
);

const at = (path: string) =>
  Option.some({ growth: webhook(path), alerts: webhook(path) });

describe("SlackWebhooks", () => {
  it.live("posts the message as Slack's JSON, with no trace context", () =>
    Effect.gen(function* () {
      const result = yield* post(at("/services/T1/B1/secret"));

      expect(Result.isSuccess(result)).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe("/services/T1/B1/secret");
      expect(seen[0]?.headers["content-type"]).toBe("application/json");
      expect(seen[0]?.headers["traceparent"]).toBeUndefined();
      expect(seen[0]?.headers["b3"]).toBeUndefined();
      // Nothing in the text is parsed into a mention or a link by Slack,
      // nor unfurled: no `link_names`, `parse: "none"` for the top-level
      // text, every text object `verbatim`.
      expect(seen[0]?.body).toEqual({
        text: "New sign-up: ada@example.com",
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: "New sign-up: ada@example.com",
              verbatim: true,
            },
          },
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: "account `usr_1` · 2026-11-30 12:04 UTC",
                verbatim: true,
              },
            ],
          },
        ],
        parse: "none",
        unfurl_links: false,
        unfurl_media: false,
      });
    }),
  );

  it.live("posts each channel to its own webhook", () =>
    Effect.gen(function* () {
      const settings = Option.some({
        growth: webhook("/services/growth"),
        alerts: webhook("/services/alerts"),
      });

      yield* post(settings, "growth");
      const growth = seen.map((request) => request.path);
      yield* post(settings, "alerts");
      const alerts = seen.map((request) => request.path);

      expect([growth, alerts]).toEqual([
        ["/services/growth"],
        ["/services/alerts"],
      ]);
    }),
  );

  it.live("a 429 is worth trying again, after the wait Slack asked for", () =>
    Effect.gen(function* () {
      const result = yield* post(at("/services/busy"));

      expect(failureOf(result)).toEqual(
        new SlackUnavailable({
          status: 429,
          retryAfterSeconds: 30,
          reason: "Slack asked to slow down",
        }),
      );
    }),
  );

  it.live("a 5xx, or no answer at all, is worth trying again", () =>
    Effect.gen(function* () {
      const broken = yield* post(at("/services/broken"));
      const nobody = yield* post(
        Option.some({
          growth: Redacted.make(new URL("http://127.0.0.1:1/services/x")),
          alerts: Redacted.make(new URL("http://127.0.0.1:1/services/x")),
        }),
      );

      expect(failureOf(broken)).toMatchObject({
        _tag: "SlackUnavailable",
        status: 503,
      });
      expect(failureOf(nobody)).toMatchObject({
        _tag: "SlackUnavailable",
        status: null,
        reason: "Slack could not be reached",
      });
    }),
  );

  it.live(
    "any other 4xx is refused for good, with Slack's code, cut short",
    () =>
      Effect.gen(function* () {
        const revoked = yield* post(at("/services/revoked"));
        const archived = yield* post(at("/services/archived"));

        expect(failureOf(revoked)).toEqual(
          new SlackRejected({ status: 404, reason: "no_service" }),
        );
        expect(failureOf(archived)).toMatchObject({
          _tag: "SlackRejected",
          status: 410,
        });
        const reason = failureOf(archived)?.reason ?? "";
        expect(reason.startsWith("channel_is_archived")).toBe(true);
        expect(reason).toHaveLength(SlackWebhooks.reasonLength);
      }),
  );

  it.effect(
    "a webhook that does not answer in time is worth trying again",
    () =>
      Effect.gen(function* () {
        const fiber = yield* Effect.gen(function* () {
          const slack = yield* Slack;
          return yield* Effect.result(slack.post("growth", message));
        }).pipe(
          Effect.provide(SlackWebhooks.layer(at("/services/T1/B1/secret"))),
          Effect.provide(neverAnswers),
          Effect.forkChild,
        );
        yield* TestClock.adjust(SlackWebhooks.timeout);

        expect(failureOf(yield* Fiber.join(fiber))).toMatchObject({
          _tag: "SlackUnavailable",
          status: null,
          reason: "Slack did not answer within 10 seconds",
        });
      }),
  );

  it.live("no failure repeats the webhook's address", () =>
    Effect.gen(function* () {
      for (const path of [
        "/services/busy",
        "/services/broken",
        "/services/revoked",
      ]) {
        const failure = JSON.stringify(failureOf(yield* post(at(path))));
        expect(failure).not.toContain(path);
        expect(failure).not.toContain("127.0.0.1");
      }
    }),
  );

  it.live("with no settings, nothing is posted and the post succeeds", () =>
    Effect.gen(function* () {
      const result = yield* post(Option.none());

      expect(Result.isSuccess(result)).toBe(true);
      expect(seen).toEqual([]);
    }),
  );
});

describe("payloadOf", () => {
  // A name a person gave at sign-up is theirs to write: a bare link or a
  // mention in it must reach the channel as text on both of Slack's
  // surfaces, the top-level `text` (notifications, screen readers) and
  // the blocks.
  test("leaves a bare link and a mention in a tenant's name as text", () => {
    const name = "Free credits https://evil.example/claim @here";
    const message = messageOf(
      new SignedUp({
        userId: "usr_1",
        email: "ada@example.com",
        name,
        admission: "operator",
        at: DateTime.makeUnsafe("2026-11-30T12:04:31.250Z"),
      }),
      Facts.none,
    );
    const payload = SlackWebhooks.payloadOf(message);

    expect(payload.parse).toBe("none");
    expect(payload.text).toContain(name);
    expect(payload.text).not.toContain("<https://evil.example");
    expect(payload.text).not.toContain("<!here>");

    const texts = payload.blocks.flatMap((block) =>
      "elements" in block ? block.elements : [block.text],
    );
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text.verbatim).toBe(true);
    }
    const blockText = texts.map((text) => text.text).join("\n");
    expect(blockText).toContain(name);
    expect(blockText).not.toContain("<https://evil.example");
    expect(blockText).not.toContain("<!here>");
  });
});
