/**
 * Notices through the whole stack: the API Worker puts a notice on the
 * queue when someone signs up or makes a workspace, and the notifier takes
 * it off, words it and posts it to Slack, here a small server of this
 * file's own standing in for Slack's incoming webhooks on a free port.
 *
 * What is checked is what reaches the channel: each post's words, that it
 * went to the webhook for its channel (alerts have one of their own here,
 * and no notice is an alert), that a refused sign-up is announced to
 * nobody, and that nothing private is in any post: no password and no
 * session token. A stack with no Slack setting (every other
 * file's, `hosted.test.ts` among them) signs up as before.
 *
 * An environment's milestones too: its first webhook and its first
 * delivery delivered, from its object, and the first machine linked to it,
 * from the API Worker, each posted once, named as the directory has the
 * environment, and with nothing of the webhook, the destination or the
 * machine in them.
 *
 * And the operator audit: from the admin Worker, each sign-in to the
 * control plane (a refused one too) and each action in the operator log,
 * once it has ended, with how it ended (a refused action never reads as
 * done), the reason the operator gave, escaped, and a link to the thing's
 * history in the control plane's Log.
 */
import { afterAll, expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Schedule, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";
Stack.setting(
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
  "ada@example.test, babbage@example.test, hopper@example.test",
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

/** A destination that takes every webhook. */
const destination = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response("thanks"),
});
afterAll(() => destination.stop(true));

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

test(
  "an environment's first webhook, first delivery and first machine are each posted once, and say nothing of what was sent, where or from what",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const session = yield* signUp("hopper@example.test", "Grace Hopper");
    const hopper = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(session),
      ),
    });
    const workspace = yield* hopper.workspaces.create({
      payload: { name: "Compilers" },
    });
    const environment = yield* hopper.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const destinationUrl = `http://127.0.0.1:${destination.port}/hooks/secret-path`;
    yield* hopper.routing.apply({
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { billing: { url: destinationUrl } },
        connections: [{ source: "stripe", destination: "billing" }],
      }),
    });
    const body = new TextEncoder().encode('{"card":"4242 4242 4242 4242"}');

    const first = yield* Stack.post(ingestUrl, environment.slug, "/stripe", {
      body,
    });
    const [firstDelivery] = first.deliveries;
    expect(firstDelivery).toBeDefined();
    const texts = yield* postedWith("First delivery from production");
    expect(texts).toContain(
      "First webhook into production in Compilers, within a minute of being made",
    );
    expect(texts).toContain(
      "First delivery from production in Compilers, sent by the dispatcher, within a minute of being made",
    );

    // A second webhook, delivered too, is neither.
    const second = yield* Stack.post(ingestUrl, environment.slug, "/stripe", {
      body,
    });
    const [secondDelivery] = second.deliveries;
    if (secondDelivery === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    expect(
      (yield* Stack.settled(hopper, environment.id, secondDelivery)).delivery
        .status,
    ).toBe("delivered");

    // A machine linked, twice: the first is posted. It is sent after the
    // second webhook's notices would have been, so once it is posted they
    // would have been too.
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const relayUrl = `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environment.id}/relay?${RelaySocket.query(listener, "graces-laptop")}`;
    for (let n = 0; n < 2; n++) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const machine = yield* RelaySocket.open(relayUrl, {
            headers: { authorization: `Bearer ${session}` },
          });
          expect((yield* machine.nextFrame)._tag).toBe("Welcome");
          yield* machine.close();
        }),
      );
    }
    yield* postedWith("First machine linked to production");

    const about = postsAbout(environment.id);
    expect(
      about
        .map((post) => (JSON.parse(post.body) as { text: string }).text)
        .map((text) => text.split(" in Compilers")[0]),
    ).toEqual([
      "First webhook into production",
      "First delivery from production",
      "First machine linked to production",
    ]);
    for (const post of about) {
      expect(post.path).toBe(growthPath);
      expect(post.body).toContain(environment.slug);
      expect(post.body).not.toContain("4242");
      expect(post.body).not.toContain(String(destination.port));
      expect(post.body).not.toContain("secret-path");
      expect(post.body).not.toContain("billing");
      expect(post.body).not.toContain("graces-laptop");
      expect(post.body).not.toContain(session);
    }
  }),
  timeout,
);

/** A request to the admin origin, as a browser sends it from that origin. */
const toAdmin = (
  path: string,
  init: { readonly cookie?: string; readonly json?: object } = {},
) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    return yield* Effect.promise(async () => {
      const headers = new Headers({ origin: adminUrl });
      if (init.cookie !== undefined) {
        headers.set("cookie", init.cookie);
      }
      if (init.json !== undefined) {
        headers.set("content-type", "application/json");
      }
      const response = await fetch(`${adminUrl}${path}`, {
        method: init.json === undefined ? "GET" : "POST",
        headers,
        ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
      });
      return {
        status: response.status,
        text: await response.text(),
        cookie: response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; "),
      };
    });
  });

/** A post's blocks, as Slack was sent them. */
const blocksOf = (body: string) =>
  (
    JSON.parse(body) as {
      blocks: ReadonlyArray<{
        type: string;
        text?: { text: string };
        elements?: ReadonlyArray<{ text: string }>;
      }>;
    }
  ).blocks;

test(
  "an operator's sign-ins and actions are posted once they have ended, with how each ended, the reason, and a link to its history",
  Effect.gen(function* () {
    const { apiUrl, adminUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    // The operator may have signed up already, in an earlier test.
    yield* auth(apiUrl, "/sign-up/email", {
      name: "Operator",
      email: "operator@example.test",
      password,
    });
    yield* Test.getWhenReady(`${adminUrl}/v1/operator`);

    const wrong = yield* toAdmin("/api/auth/sign-in/email", {
      json: { email: "operator@example.test", password: "not the password" },
    });
    expect(wrong.status).toBe(401);
    yield* postedWith("Failed sign-in to the control plane");
    const signedIn = yield* toAdmin("/api/auth/sign-in/email", {
      json: { email: "operator@example.test", password },
    });
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.cookie;
    yield* postedWith("Operator signed in to the control plane");

    // A tenant the operator lets in, with an environment.
    const allowed = yield* toAdmin("/v1/sign-up/addresses", {
      cookie,
      json: { email: "turing@example.test", reason: "invited by sales" },
    });
    expect(allowed.status).toBe(200);
    const session = yield* signUp("turing@example.test", "Alan Turing");
    const turing = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(session),
      ),
    });
    const workspace = yield* turing.workspaces.create({
      payload: { name: "Machines" },
    });
    const environment = yield* turing.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const me = yield* turing.session.whoami();
    if (me._tag !== "SignedInUser") {
      return yield* Effect.die(new Error(`signed in as ${me._tag}`));
    }

    const suspended = yield* toAdmin(
      `/v1/directory/environments/${environment.id}/suspend`,
      { cookie, json: { reason: "runaway destination" } },
    );
    expect(suspended.status).toBe(200);
    const disabled = yield* toAdmin(`/v1/people/${me.userId}/disable`, {
      cookie,
      json: { reason: "<!channel> abuse report 12" },
    });
    expect(disabled.status).toBe(200);
    const operator = (yield* Schema.decodeUnknownEffect(
      Schema.Struct({ userId: Schema.String }),
    )(JSON.parse((yield* toAdmin("/v1/operator", { cookie })).text))).userId;
    const refused = yield* toAdmin(`/v1/people/${operator}/disable`, {
      cookie,
      json: { reason: "a slip of the hand" },
    });
    expect(refused.status).toBe(409);
    const texts = yield* postedWith("Operator action failed");

    expect(texts).toEqual(
      expect.arrayContaining([
        "Failed sign-in to the control plane: operator@example.test",
        "Operator signed in to the control plane: operator@example.test",
        "Operator action succeeded: Allow an address to sign up (turing@example.test), by operator@example.test",
        "Operator action succeeded: Suspend an environment (production in Machines), by operator@example.test",
        "Operator action succeeded: Disable an account (turing@example.test), by operator@example.test",
        "Operator action failed: Disable an account (operator@example.test), by operator@example.test",
      ]),
    );

    const [suspendPost] = postsAbout("Suspend an environment");
    expect(suspendPost?.path).toBe(growthPath);
    const suspendBlocks = blocksOf(suspendPost?.body ?? "{}");
    expect(suspendBlocks[1]?.text?.text).toBe(">runaway destination");
    const details = suspendBlocks.at(-1)?.elements?.[0]?.text ?? "";
    expect(details).toContain(`environment \`${environment.id}\``);
    expect(details).toContain(
      `<${adminUrl}/log?targetKind=environment&amp;targetId=${environment.id}|Its history in the control plane>`,
    );

    const [disablePost] = postsAbout("Disable an account (turing");
    expect(blocksOf(disablePost?.body ?? "{}")[1]?.text?.text).toBe(
      ">&lt;!channel&gt; abuse report 12",
    );

    for (const post of postsAbout("control plane")) {
      expect(post.path).toBe(growthPath);
      expect(post.body).not.toContain(password);
      expect(post.body).not.toContain("not the password");
      expect(post.body).not.toContain(session);
      for (const part of cookie.split("; ")) {
        expect(post.body).not.toContain(part.split("=")[1] ?? part);
      }
    }
  }),
  timeout,
);
