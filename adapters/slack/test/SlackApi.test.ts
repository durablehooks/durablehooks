/**
 * The Slack adapter against a server on this machine standing in for
 * Slack's Web API: what it sends to `chat.postMessage` and `chat.update`,
 * with the bot token as a bearer token and to which channel each notice
 * goes; a reply in a thread and a broadcast one; where a posted message
 * is, from Slack's answer; and how each answer is sorted, into done, try
 * again (`SlackUnavailable`) or dropped (`SlackRejected`), with the token
 * in no failure. And with no settings, nothing is posted at all.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type PostOptions,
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
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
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
import * as SlackApi from "../src/SlackApi.ts";
import type * as SlackSettings from "../src/SlackSettings.ts";

const token = "xoxb-1111-2222-secrettoken";
const growth = "C0GROWTH01";
const alerts = "C0ALERTS01";

interface Seen {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Array<Seen> = [];
let posts = 0;

/** How the stand-in answers the next call, when a test says otherwise. */
let answer: ((seen: Seen) => Response) | undefined;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const call: Seen = {
        path: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
        body: (await request.json()) as Record<string, unknown>,
      };
      seen.push(call);
      if (answer !== undefined) {
        return answer(call);
      }
      if (call.headers["authorization"] !== `Bearer ${token}`) {
        return Response.json({ ok: false, error: "invalid_auth" });
      }
      switch (call.path) {
        case "/api/chat.postMessage":
          posts += 1;
          return Response.json({
            ok: true,
            channel: call.body["channel"],
            ts: `1764504271.00010${posts}`,
            message: { text: call.body["text"] },
          });
        case "/api/chat.update":
          return Response.json({
            ok: true,
            channel: call.body["channel"],
            ts: call.body["ts"],
            text: call.body["text"],
          });
        default:
          return Response.json({ ok: false, error: "unknown_method" });
      }
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

const settings = (
  values: Partial<SlackSettings.Settings> = {},
): Option.Option<SlackSettings.Settings> =>
  Option.some({
    token: Redacted.make(token),
    apiUrl: new URL(`http://127.0.0.1:${server.port}/api/`),
    growth,
    alerts,
    ...values,
  });

const message = new SlackMessage({
  text: "New sign-up: ada@example.com",
  blocks: [
    new Section({ text: "New sign-up: ada@example.com" }),
    new Context({ elements: ["account `usr_1` · 2026-11-30 12:04 UTC"] }),
  ],
});

const blocksJson = [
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
];

/** What a call failed with, or undefined if it succeeded. */
const failureOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : undefined;

/** Uses the adapter once, with these settings, and says how it ended. */
const using = <A, E>(
  given: Option.Option<SlackSettings.Settings>,
  f: (slack: Slack["Service"]) => Effect.Effect<A, E>,
  answering?: (seen: Seen) => Response,
) =>
  Effect.gen(function* () {
    seen = [];
    answer = answering;
    const slack = yield* Slack;
    return yield* Effect.result(f(slack));
  }).pipe(
    Effect.ensuring(Effect.sync(() => (answer = undefined))),
    Effect.provide(SlackApi.layer(given)),
    Effect.provide(FetchHttpClient.layer),
  );

/** Posts once to `channel`, and says how it ended. */
const post = (
  given: Option.Option<SlackSettings.Settings>,
  options: {
    readonly channel?: Channel;
    readonly post?: PostOptions;
    readonly answering?: (seen: Seen) => Response;
  } = {},
) =>
  using(
    given,
    (slack) => slack.post(options.channel ?? "growth", message, options.post),
    options.answering,
  );

/** A Slack that takes the request and never answers. */
const neverAnswers = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make(() => Effect.never),
);

const refused = (error: string) => () =>
  Response.json({ ok: false, error }, { status: 200 });

describe("SlackApi", () => {
  it.live(
    "posts the message with chat.postMessage, the bot token and no trace context, and answers where it is",
    () =>
      Effect.gen(function* () {
        const result = yield* post(settings());

        expect(result).toEqual(
          Result.succeed(
            Option.some(
              new SlackRef({ channel: growth, ts: `1764504271.00010${posts}` }),
            ),
          ),
        );
        expect(seen).toHaveLength(1);
        expect(seen[0]?.path).toBe("/api/chat.postMessage");
        expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${token}`);
        expect(seen[0]?.headers["content-type"]).toBe(
          "application/json; charset=utf-8",
        );
        expect(seen[0]?.headers["traceparent"]).toBeUndefined();
        expect(seen[0]?.headers["b3"]).toBeUndefined();
        // Nothing in the text is parsed into a mention or a link by Slack,
        // nor unfurled: no `link_names`, `parse: "none"` for the top-level
        // text, every text object `verbatim`. The token is in the header
        // alone.
        expect(seen[0]?.body).toEqual({
          channel: growth,
          text: "New sign-up: ada@example.com",
          blocks: blocksJson,
          parse: "none",
          unfurl_links: false,
          unfurl_media: false,
        });
      }),
  );

  it.live("posts each channel to its own Slack channel", () =>
    Effect.gen(function* () {
      yield* post(settings(), { channel: "growth" });
      const toGrowth = seen.map((call) => call.body["channel"]);
      yield* post(settings(), { channel: "alerts" });
      const toAlerts = seen.map((call) => call.body["channel"]);

      expect([toGrowth, toAlerts]).toEqual([[growth], [alerts]]);
    }),
  );

  it.live(
    "a reply goes to its thread's channel, under its first message, broadcast when asked",
    () =>
      Effect.gen(function* () {
        const thread = new SlackRef({
          channel: alerts,
          ts: "1764504271.000001",
        });

        const reply = yield* post(settings(), {
          channel: "growth",
          post: { thread },
        });
        const quiet = seen[0]?.body;
        yield* post(settings(), {
          channel: "growth",
          post: { thread, broadcast: true },
        });
        const loud = seen[0]?.body;

        expect(Result.isSuccess(reply)).toBe(true);
        expect(quiet).toMatchObject({
          channel: alerts,
          thread_ts: thread.ts,
          reply_broadcast: false,
        });
        expect(loud).toMatchObject({
          channel: alerts,
          thread_ts: thread.ts,
          reply_broadcast: true,
        });
      }),
  );

  it.live("edits a message with chat.update, where it is", () =>
    Effect.gen(function* () {
      const ref = new SlackRef({ channel: growth, ts: "1764504271.000009" });
      const result = yield* using(settings(), (slack) =>
        slack.update(ref, message),
      );

      expect(Result.isSuccess(result)).toBe(true);
      expect(seen.map((call) => call.path)).toEqual(["/api/chat.update"]);
      expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${token}`);
      // `parse` again, since chat.update goes back to Slack's default
      // without it.
      expect(seen[0]?.body).toEqual({
        channel: growth,
        ts: ref.ts,
        text: "New sign-up: ada@example.com",
        blocks: blocksJson,
        parse: "none",
      });
    }),
  );

  it.live(
    "a token Slack does not know is refused for good, with its code",
    () =>
      Effect.gen(function* () {
        const result = yield* post(
          settings({ token: Redacted.make("xoxb-not-the-one") }),
        );

        expect(failureOf(result)).toEqual(
          new SlackRejected({ status: 200, reason: "invalid_auth" }),
        );
      }),
  );

  it.live(
    "every other code of ok: false is refused for good, for a post and an edit alike",
    () =>
      Effect.gen(function* () {
        for (const code of [
          "not_in_channel",
          "channel_not_found",
          "is_archived",
          "missing_scope",
          "token_revoked",
          "invalid_blocks",
        ]) {
          expect(
            failureOf(yield* post(settings(), { answering: refused(code) })),
          ).toEqual(new SlackRejected({ status: 200, reason: code }));
        }
        const ref = new SlackRef({ channel: growth, ts: "1.0" });
        for (const code of ["message_not_found", "cant_update_message"]) {
          const result = yield* using(
            settings(),
            (slack) => slack.update(ref, message),
            refused(code),
          );
          expect(failureOf(result)).toEqual(
            new SlackRejected({ status: 200, reason: code }),
          );
        }
      }),
  );

  it.live(
    "Slack's own word that it is limiting or failing is worth trying again",
    () =>
      Effect.gen(function* () {
        for (const code of [
          "ratelimited",
          "rate_limited",
          "internal_error",
          "fatal_error",
          "service_unavailable",
          "request_timeout",
        ]) {
          expect(
            failureOf(yield* post(settings(), { answering: refused(code) })),
          ).toEqual(
            new SlackUnavailable({
              status: 200,
              retryAfterSeconds: null,
              reason: code,
            }),
          );
        }
      }),
  );

  it.live("a 429 is worth trying again, after the wait Slack asked for", () =>
    Effect.gen(function* () {
      const result = yield* post(settings(), {
        answering: () =>
          Response.json(
            { ok: false, error: "ratelimited" },
            { status: 429, headers: { "retry-after": "30" } },
          ),
      });
      const bare = yield* post(settings(), {
        answering: () =>
          new Response("", { status: 429, headers: { "retry-after": "soon" } }),
      });

      expect(failureOf(result)).toEqual(
        new SlackUnavailable({
          status: 429,
          retryAfterSeconds: 30,
          reason: "ratelimited",
        }),
      );
      expect(failureOf(bare)).toEqual(
        new SlackUnavailable({
          status: 429,
          retryAfterSeconds: null,
          reason: "Slack asked to slow down",
        }),
      );
    }),
  );

  it.live(
    "a 5xx, no answer, or an answer that is not Slack's JSON is worth trying again",
    () =>
      Effect.gen(function* () {
        const broken = yield* post(settings(), {
          answering: () => new Response("upstream down", { status: 503 }),
        });
        const nobody = yield* post(
          settings({ apiUrl: new URL("http://127.0.0.1:1/api/") }),
        );
        const html = yield* post(settings(), {
          answering: () => new Response("<html>a proxy</html>"),
        });
        const nowhere = yield* post(settings(), {
          answering: () => Response.json({ ok: true }),
        });

        expect(failureOf(broken)).toEqual(
          new SlackUnavailable({
            status: 503,
            retryAfterSeconds: null,
            reason: "Slack failed",
          }),
        );
        expect(failureOf(nobody)).toMatchObject({
          _tag: "SlackUnavailable",
          status: null,
          reason: "Slack could not be reached",
        });
        expect(failureOf(html)).toMatchObject({
          _tag: "SlackUnavailable",
          status: 200,
          reason: "Slack's answer was not its JSON",
        });
        expect(failureOf(nowhere)).toMatchObject({
          _tag: "SlackUnavailable",
          reason: "Slack's answer did not say where the message is",
        });
      }),
  );

  it.live(
    "any other status is refused for good, with Slack's code or its answer cut short",
    () =>
      Effect.gen(function* () {
        const coded = yield* post(settings(), {
          answering: () =>
            Response.json(
              { ok: false, error: "invalid_arguments" },
              { status: 400 },
            ),
        });
        const long = yield* post(settings(), {
          answering: () =>
            new Response(`gone${"!".repeat(500)}`, { status: 410 }),
        });

        expect(failureOf(coded)).toEqual(
          new SlackRejected({ status: 400, reason: "invalid_arguments" }),
        );
        const reason = failureOf(long)?.reason ?? "";
        expect(reason.startsWith("gone")).toBe(true);
        expect(reason).toHaveLength(SlackApi.reasonLength);
      }),
  );

  it.effect("Slack not answering in time is worth trying again", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.gen(function* () {
        const slack = yield* Slack;
        return yield* Effect.result(slack.post("growth", message));
      }).pipe(
        Effect.provide(SlackApi.layer(settings())),
        Effect.provide(neverAnswers),
        Effect.forkChild,
      );
      yield* TestClock.adjust(SlackApi.timeout);

      expect(failureOf(yield* Fiber.join(fiber))).toMatchObject({
        _tag: "SlackUnavailable",
        status: null,
        reason: "Slack did not answer within 10 seconds",
      });
    }),
  );

  it.live("no failure repeats the token", () =>
    Effect.gen(function* () {
      const failures = [
        yield* post(settings(), { answering: refused("not_in_channel") }),
        yield* post(settings(), { answering: refused("ratelimited") }),
        yield* post(settings(), {
          answering: () => new Response("upstream down", { status: 503 }),
        }),
        yield* post(settings({ apiUrl: new URL("http://127.0.0.1:1/api/") })),
      ].map((result) => JSON.stringify(failureOf(result)));
      for (const failure of failures) {
        expect(failure).not.toContain("secrettoken");
        expect(failure).not.toContain("xoxb-");
      }
    }),
  );

  it.live(
    "with no settings, nothing is posted or edited, and both succeed",
    () =>
      Effect.gen(function* () {
        const posted = yield* post(Option.none());
        const edited = yield* using(Option.none(), (slack) =>
          slack.update(new SlackRef({ channel: growth, ts: "1.0" }), message),
        );

        expect(posted).toEqual(Result.succeed(Option.none()));
        expect(Result.isSuccess(edited)).toBe(true);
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
    const payload = SlackApi.payloadOf(message);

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
