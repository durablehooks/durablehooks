/**
 * Notices through the whole stack: the API Worker puts a notice on the
 * queue when someone signs up or makes a workspace, and the notifier takes
 * it off, words it and posts it to Slack, here a small server of this
 * file's own standing in for Slack's incoming webhooks on a free port.
 *
 * What is checked is what reaches the channel: each post's words, that it
 * went to the webhook for its channel (alerts have one of their own here,
 * and neither notice is an alert), that a refused sign-up is announced to
 * nobody, and that nothing private is in any post: no password and no
 * session token. A stack with no Slack setting (every other
 * file's, `hosted.test.ts` among them) signs up as before.
 */
import { afterAll, expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";
Stack.setting(
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
  "ada@example.test, babbage@example.test",
);
Stack.setting("DURABLEHOOKS_OPERATORS", "operator@example.test");

/** What the stand-in was posted, in order. */
const posted: Array<{ readonly path: string; readonly body: string }> = [];

const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    posted.push({
      path: new URL(request.url).pathname,
      body: await request.text(),
    });
    return new Response("ok");
  },
});
afterAll(() => slack.stop(true));

const growthPath = "/services/T000/B000/growth";
const alertsPath = "/services/T000/B111/alerts";

const { test, stack } = Stack.make({
  slack: {
    url: `http://127.0.0.1:${slack.port}${growthPath}`,
    alertsUrl: `http://127.0.0.1:${slack.port}${alertsPath}`,
  },
});
const { timeout } = Stack;

const password = "correct horse battery staple";
const Token = Schema.Struct({ token: Schema.String });

/** Calls one of the sign-in system's own endpoints. */
const auth = (apiUrl: string, path: string, body: Record<string, string>) =>
  HttpClient.execute(
    HttpClientRequest.post(`${apiUrl}/api/auth${path}`).pipe(
      HttpClientRequest.setHeader("origin", apiUrl),
      HttpClientRequest.bodyJsonUnsafe(body),
    ),
  );

/** Signs up, then in, and answers the session's token. */
const signUp = (email: string, name: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const created = yield* auth(apiUrl, "/sign-up/email", {
      name,
      email,
      password,
    });
    expect(created.status).toBe(200);
    const signedIn = yield* auth(apiUrl, "/sign-in/email", { email, password });
    expect(signedIn.status).toBe(200);
    const { token } = yield* Schema.decodeUnknownEffect(Token)(
      yield* signedIn.json,
    );
    return token;
  });

/** Every post's text, once one of them says `wanted`, within 30 seconds. */
const postedWith = (wanted: string) =>
  Effect.suspend(() => {
    const texts = posted.map(
      (post) => (JSON.parse(post.body) as { text: string }).text,
    );
    return texts.some((text) => text.includes(wanted))
      ? Effect.succeed(texts)
      : Effect.fail(`nothing posted says ${wanted}`);
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 120 }),
  );

/** The posts, as Slack was sent them, that mention this. */
const postsAbout = (text: string) =>
  posted.filter((post) => post.body.includes(text));

test(
  "a sign-up is posted to the growth channel with how it was let in, and a refused one is not",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const refused = yield* auth(apiUrl, "/sign-up/email", {
      name: "Stranger",
      email: "stranger@example.test",
      password,
    });
    expect(refused.status).toBe(403);

    const token = yield* signUp("ada@example.test", "Ada Lovelace");
    yield* postedWith("ada@example.test");

    const posts = postsAbout("New sign-up: ada@example.test");
    expect(posts.map((post) => post.path)).toEqual([growthPath]);
    const body = JSON.parse(posts[0]?.body ?? "{}") as {
      text: string;
      blocks: ReadonlyArray<{ type: string }>;
    };
    expect(body.text).toBe(
      "New sign-up: ada@example.test (Ada Lovelace), on the deployment's sign-up list",
    );
    expect(body.blocks.map((block) => block.type)).toEqual([
      "section",
      "context",
    ]);
    expect(postsAbout("stranger@example.test")).toEqual([]);
    for (const post of posted) {
      expect(post.body).not.toContain(password);
      expect(post.body).not.toContain(token);
    }
  }),
  timeout,
);

test(
  "an operator's own sign-up says so",
  Effect.gen(function* () {
    yield* signUp("operator@example.test", "");
    const texts = yield* postedWith("operator@example.test");

    expect(texts).toContain(
      "New sign-up: operator@example.test, an operator's address",
    );
  }),
  timeout,
);

test(
  "a new workspace is posted with who made it and whether it is their first, and nothing private",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const session = yield* signUp("babbage@example.test", "Charles Babbage");
    const babbage = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(session),
      ),
    });

    const first = yield* babbage.workspaces.create({
      payload: { name: "Analytical Engines" },
    });
    yield* postedWith("New workspace: Analytical Engines");
    yield* babbage.workspaces.create({
      payload: { name: "Difference Engines" },
    });
    const texts = yield* postedWith("New workspace: Difference Engines");

    expect(texts).toContain(
      "New workspace: Analytical Engines, made by babbage@example.test, their first",
    );
    expect(texts).toContain(
      "New workspace: Difference Engines, made by babbage@example.test, not their first",
    );
    const [post] = postsAbout("New workspace: Analytical Engines");
    expect(post?.path).toBe(growthPath);
    expect(post?.body).toContain(first.id);
    for (const sent of posted) {
      expect(sent.path).not.toBe(alertsPath);
      expect(sent.body).not.toContain(password);
      expect(sent.body).not.toContain(session);
    }
  }),
  timeout,
);
