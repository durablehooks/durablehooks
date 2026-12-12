/**
 * Notices through the whole stack: the API Worker puts a notice on the
 * queue when someone signs up or makes a workspace, and the notifier takes
 * it off, words it and posts it to Slack as the Slack app, here a small
 * server of this file's own standing in for Slack's Web API
 * (`chat.postMessage`, `chat.update`, and for the control plane
 * `auth.test` and `conversations.list`) on a free port, which checks the
 * app's bot token and answers each post with where it is.
 *
 * Nothing is posted until an operator chooses the channels, in the
 * control plane (`/v1/settings/slack`), from those the app can see: one it
 * is not in, or that Slack does not list, is refused. The choice is in
 * the operator log, and its notice is the first posted, to the growth
 * channel it chose. A choice changed later is used within the notifier's
 * half a minute, and its own notice at once.
 *
 * What is checked is what reaches the channel: each post's words, that it
 * went to the channel ID for its channel (alerts have one of their own
 * here, and no notice is an alert), that a refused sign-up is announced to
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
 *
 * And the notifier's scheduled jobs, run by hand through the local
 * runtime's route for a cron trigger, as Cloudflare would run them: the
 * canary going quiet is posted to the alerts channel (and only once while
 * it stays quiet), its return too, and the daily digest to the usage
 * channel. A stand-in canary of this file's own answers with a report
 * whose last check the test sets, and whose last run is days ago, which
 * is never a sign of a canary stopped. The hourly checks need
 * hours of usage to find anything, so here they are only seen to run,
 * every one of them, against the stack's own databases; what they find is
 * tested on its own (`apps/notifier/test/Jobs.test.ts`).
 *
 * And the errors the other Workers have, which the notifier hears as
 * their Tail Worker: here the admin Worker answering 502 because the
 * stand-in canary refuses its token, a genuine failure of the control
 * plane's canary screen. The first is posted to the alerts channel as new,
 * the ones after it only counted, and the hourly job's roll-up says how
 * many there were; none of it carries the canary's token, its address or
 * the operator's cookie. A destination answering 503 before it is not an
 * error of ours, and is posted as nothing.
 *
 * And a deploy's two notices, put on the queue as CI puts them (the JSON
 * `.github/scripts/deploy-notice.sh` prints, handed to the notifier's
 * queue handler through the local runtime's route for it): one message,
 * edited to how the deploy ended, with the end as a reply under it.
 *
 * And threads: a sign-up starts one, and the workspace its person makes
 * and that workspace's first webhook reply in it, while its first message
 * is edited to list them; the canary going quiet starts one, and its
 * return replies there, shown in the channel too, and edits the first
 * message to say it is over; and the errors' roll-up replies in the
 * thread of the post that said the error was new.
 */
import { afterAll, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Schedule, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as RelaySocket from "./RelaySocket.ts";
import * as StageFiles from "../support/StageFiles.ts";
import * as Stack from "./Stack.ts";

// Sign-in on, in a lane of its own (`Lanes.ts`): every notice the stack
// makes is this file's.

/** The app's bot token, which the stand-in takes and no other. */
const slackToken = "xoxb-0000-0000-notices-tests-token";
const usageChannel = "C0USAGE001";
const deploysChannel = "C0DEPLOY01";
const growthChannel = "C0GROWTH01";
const alertsChannel = "G0ALERTS01";
/** A channel the app is in, chosen in place of the growth channel later. */
const launchesChannel = "C0LAUNCH01";
/** A channel the app can see and is not in. */
const outsideChannel = "C0OUTSIDE1";

/**
 * The channels the app can see, as `conversations.list` answers them, in
 * two pages: an archived one is never listed, as Slack leaves it out when
 * asked.
 */
let usageListed = true;
let listingFailed = false;
const rejectedConfirmations: Array<string> = [];
const channelPages = [
  [
    { id: usageChannel, name: "usage", is_private: true, is_member: true },
    { id: deploysChannel, name: "dplo", is_private: true, is_member: true },
    { id: growthChannel, name: "growth", is_private: false, is_member: true },
    { id: outsideChannel, name: "random", is_private: false, is_member: false },
  ],
  [
    { id: alertsChannel, name: "alerts", is_private: true, is_member: true },
    {
      id: launchesChannel,
      name: "launches",
      is_private: false,
      is_member: true,
    },
  ],
];

/** A call the stand-in for Slack's Web API took, in order. */
interface Posted {
  /** `chat.postMessage` or `chat.update`. */
  readonly method: string;
  /** The channel ID it went to. */
  readonly channel: string;
  /** Where the message is: the `ts` answered for a post, or the edited one's. */
  readonly ts: string;
  /** For a reply, the thread's first message; for an edit, the message. */
  readonly threadTs: string | undefined;
  readonly broadcast: boolean | undefined;
  readonly text: string;
  readonly blocks: ReadonlyArray<{ readonly type: string }>;
  /** The request's body as Slack was sent it. */
  readonly body: string;
}
const posted: Array<Posted> = [];
let messages = 0;

const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const method = new URL(request.url).pathname.replace(/^\/api\//, "");
    if (request.headers.get("authorization") !== `Bearer ${slackToken}`) {
      return Response.json({ ok: false, error: "invalid_auth" });
    }
    const body = await request.text();
    if (method === "auth.test") {
      return Response.json({
        ok: true,
        url: "https://engines.slack.com/",
        team: "Analytical Engines",
        user: "durablehooks",
        team_id: "T0ENGINES1",
        user_id: "U0BOT00001",
        bot_id: "B0BOT00001",
      });
    }
    if (method === "conversations.list") {
      if (listingFailed)
        return Response.json({ ok: false, error: "missing_scope" });
      const form = new URLSearchParams(body);
      const page = form.get("cursor") === "page-2" ? 1 : 0;
      return Response.json({
        ok: true,
        channels: channelPages[page]?.filter(
          (channel) => usageListed || channel.id !== usageChannel,
        ),
        response_metadata: { next_cursor: page === 0 ? "page-2" : "" },
      });
    }
    if (method !== "chat.postMessage" && method !== "chat.update") {
      return Response.json({ ok: false, error: "unknown_method" });
    }
    messages += 1;
    const call = JSON.parse(body) as {
      channel: string;
      ts?: string;
      thread_ts?: string;
      reply_broadcast?: boolean;
      text: string;
      blocks: ReadonlyArray<{ type: string }>;
    };
    if (
      listingFailed &&
      call.channel === alertsChannel &&
      call.text.includes("Choose the Slack channels")
    ) {
      rejectedConfirmations.push(call.channel);
      return Response.json({ ok: false, error: "not_in_channel" });
    }
    const ts = call.ts ?? `1764504271.${String(messages).padStart(6, "0")}`;
    posted.push({
      method,
      channel: call.channel,
      ts,
      threadTs: method === "chat.update" ? call.ts : call.thread_ts,
      broadcast: call.reply_broadcast,
      text: call.text,
      blocks: call.blocks,
      body,
    });
    return Response.json({ ok: true, channel: call.channel, ts });
  },
});
afterAll(() => slack.stop(true));

/** A destination that refuses every webhook, as a broken one does. */
const failing = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response("down for maintenance", { status: 503 }),
});
afterAll(() => failing.stop(true));

/** A destination that takes every webhook. */
const destination = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response("thanks"),
});
afterAll(() => destination.stop(true));

const canaryToken = "canary-token-for-the-notices-tests";

/**
 * When the stand-in canary says it last checked: now, unless a test says
 * otherwise, so the five-minute job, which the local runtime also runs on
 * its own, finds nothing until a test wants it to. It says it last sent
 * days ago, always: a canary sends only when someone runs it, so that is
 * never a sign it has stopped.
 */
const canaryHeard: { quietSince: Date | null; refuses: boolean } = {
  quietSince: null,
  refuses: false,
};

const canary = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    if (
      canaryHeard.refuses ||
      request.headers.get("authorization") !== `Bearer ${canaryToken}`
    ) {
      return Response.json(
        { _tag: "CanaryUnauthorized", message: "Who are you?" },
        { status: 401 },
      );
    }
    if (new URL(request.url).pathname !== "/report") {
      return new Response("Not Found", { status: 404 });
    }
    const now = new Date();
    const heard = (canaryHeard.quietSince ?? now).toISOString();
    const lastRun = new Date(now.getTime() - 3 * 86_400_000).toISOString();
    return Response.json({
      generatedAt: now.toISOString(),
      target: { api: "https://api.example.test", environmentId: "env_1" },
      from: new Date(now.getTime() - 86_400_000).toISOString(),
      until: now.toISOString(),
      lastSentAt: lastRun,
      lastCheckedAt: heard,
      sent: 0,
      right: 0,
      open: 0,
      wrong: 0,
      firstAttemptMillis: null,
      repeats: 0,
      scenarios: [],
    });
  },
});
afterAll(() => canary.stop(true));

const { test, stack } = Stack.make({
  slack: {
    token: slackToken,
    apiUrl: `http://127.0.0.1:${slack.port}/api/`,
  },
  canary: { url: `http://127.0.0.1:${canary.port}`, token: canaryToken },
  operators: ["operator@example.test", "chooser@example.test"],
  signUp: [
    "ada@example.test",
    "babbage@example.test",
    "hopper@example.test",
    "noether@example.test",
    "lovelace@example.test",
  ],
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

/**
 * Every post's text, once each of `wanted` is said by one of them, in any
 * order, within 30 seconds: the queue does not keep the order notices
 * were sent in.
 */
const postedWithAll = (wanted: ReadonlyArray<string>) =>
  Effect.suspend(() => {
    const texts = posted.map((post) => post.text);
    const missing = wanted.filter(
      (each) => !texts.some((text) => text.includes(each)),
    );
    return missing.length === 0
      ? Effect.succeed(texts)
      : Effect.fail(`nothing posted says ${missing.join(", ")}`);
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_500 }),
  );

/** Every post's text, once one of them says `wanted`, within 30 seconds. */
const postedWith = (wanted: string) => postedWithAll([wanted]);

/** The posts, as Slack was sent them, that mention this. */
const postsAbout = (text: string) =>
  posted.filter((post) => post.body.includes(text));

/** The new messages (`chat.postMessage`) that mention this. */
const messagesAbout = (text: string) =>
  postsAbout(text).filter((post) => post.method === "chat.postMessage");

/** The calls that match, once one does, within 30 seconds. */
const callsWhere = (what: string, matches: (post: Posted) => boolean) =>
  Effect.suspend(() => {
    const found = posted.filter(matches);
    return found.length > 0
      ? Effect.succeed(found)
      : Effect.fail(`no call to Slack yet: ${what}`);
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_500 }),
  );

/** The edits of the message at `ts`, once one says `text`. */
const editedWith = (ts: string, text: string) =>
  callsWhere(
    `an edit of ${ts} saying ${text}`,
    (post) =>
      post.method === "chat.update" &&
      post.threadTs === ts &&
      post.body.includes(text),
  );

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

/** A request to the admin origin, as a browser sends it from that origin. */
const toAdmin = (
  path: string,
  init: {
    readonly cookie?: string;
    readonly json?: object;
    readonly method?: string;
  } = {},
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
        method: init.method ?? (init.json === undefined ? "GET" : "POST"),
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

/** Signs in to the control plane as an operator: the session's cookie. */
const operatorSignedIn = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl, adminUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    // The operator may have signed up already, in an earlier test.
    yield* auth(apiUrl, "/sign-up/email", {
      name: "Operator",
      email,
      password,
    });
    yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
    const signedIn = yield* toAdmin("/api/auth/sign-in/email", {
      json: { email, password },
    });
    expect(signedIn.status).toBe(200);
    return signedIn.cookie;
  });

/** Chooses the channels in the control plane, as an operator does. */
const choose = (
  cookie: string,
  choice: {
    readonly expectedRevision?: number;
    readonly growth: string;
    readonly alerts: string | null;
    readonly usage?: string | null;
    readonly deploys?: string | null;
  },
  reason = "where notices go",
) =>
  toAdmin("/v1/settings/slack", {
    cookie,
    method: "PUT",
    json: {
      expectedRevision: 0,
      usage: null,
      deploys: null,
      ...choice,
      reason,
    },
  });

/** Waits for the notifier to say it posted nothing, as often as `times`. */
const notPosted = (times: number) =>
  Effect.gen(function* () {
    const { notifierLog } = yield* stack;
    return yield* Effect.suspend(() =>
      Effect.map(
        notifierLog,
        (log) => log.split("no Slack channels are chosen").length - 1 >= times,
      ),
    ).pipe(
      Effect.flatMap((said) =>
        said ? Effect.void : Effect.fail("the notifier has not said it yet"),
      ),
      Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_500 }),
    );
  });

const SlackSettings = Schema.Struct({
  app: Schema.Unknown,
  channels: Schema.Struct({
    _tag: Schema.String,
    complete: Schema.optional(Schema.Boolean),
    channels: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          private: Schema.Boolean,
          member: Schema.Boolean,
        }),
      ),
    ),
  }),
  choice: Schema.NullOr(
    Schema.Struct({
      revision: Schema.Int,
      usage: Schema.NullOr(
        Schema.Struct({ id: Schema.String, name: Schema.String }),
      ),
      deploys: Schema.NullOr(
        Schema.Struct({ id: Schema.String, name: Schema.String }),
      ),
      growth: Schema.Struct({ id: Schema.String, name: Schema.String }),
      alerts: Schema.NullOr(
        Schema.Struct({ id: Schema.String, name: Schema.String }),
      ),
      chosenBy: Schema.String,
    }),
  ),
});
const decodeSettings = Schema.decodeUnknownSync(
  Schema.fromJsonString(SlackSettings),
);

test(
  "nothing is posted until an operator chooses the channels, from those the app is in; the choice is logged, and its notice is the first posted",
  Effect.gen(function* () {
    // An operator's sign-up, with no channels chosen: not posted.
    yield* auth((yield* stack).apiUrl, "/sign-up/email", {
      name: "Chooser",
      email: "chooser@example.test",
      password,
    });
    yield* notPosted(1);
    expect(posted).toEqual([]);

    const cookie = yield* operatorSignedIn("chooser@example.test");
    const before = decodeSettings(
      (yield* toAdmin("/v1/settings/slack", { cookie })).text,
    );
    expect(before.app).toEqual({
      _tag: "Connected",
      team: "Analytical Engines",
      teamId: "T0ENGINES1",
      url: "https://engines.slack.com/",
      bot: "durablehooks",
      botId: "B0BOT00001",
    });
    expect(before.channels._tag).toBe("Listed");
    expect(before.channels.complete).toBe(true);
    expect(
      before.channels.channels?.map((each) => [
        each.name,
        each.private,
        each.member,
      ]),
    ).toEqual([
      ["alerts", true, true],
      ["dplo", true, true],
      ["growth", false, true],
      ["launches", false, true],
      ["random", false, false],
      ["usage", true, true],
    ]);
    expect(before.choice).toBeNull();

    // A channel the app is not in, or that Slack does not list: refused,
    // and nothing recorded.
    const outside = yield* choose(cookie, {
      growth: outsideChannel,
      alerts: null,
    });
    expect(outside.status).toBe(400);
    expect(JSON.parse(outside.text)).toMatchObject({
      _tag: "SlackChannelRefused",
      refusals: [
        {
          channel: "growth",
          id: outsideChannel,
          reason: "not-a-member",
          name: "random",
        },
      ],
    });
    expect(outside.text).toContain("invite the app to #random first");
    const missing = yield* choose(cookie, {
      growth: growthChannel,
      alerts: "C0MISSING1",
    });
    expect(missing.status).toBe(400);
    expect(JSON.parse(missing.text)).toMatchObject({
      refusals: [{ channel: "alerts", reason: "not-found" }],
    });

    const chosen = yield* choose(
      cookie,
      {
        growth: growthChannel,
        alerts: alertsChannel,
        usage: usageChannel,
        deploys: deploysChannel,
      },
      "set up <!channel> notices",
    );
    expect(chosen.status).toBe(200);
    expect(JSON.parse(chosen.text)).toMatchObject({
      growth: { id: growthChannel, name: "growth" },
      alerts: { id: alertsChannel, name: "alerts" },
      chosenBy: "chooser@example.test",
    });
    const after = decodeSettings(
      (yield* toAdmin("/v1/settings/slack", { cookie })).text,
    );
    expect(after.choice?.revision).toBe(1);
    expect(after.choice?.growth.id).toBe(growthChannel);
    expect(after.choice?.usage).toEqual({ id: usageChannel, name: "usage" });
    expect(after.choice?.deploys).toEqual({ id: deploysChannel, name: "dplo" });

    // In the operator log, and posted to the growth channel it chose.
    const logged = JSON.parse(
      (yield* toAdmin("/v1/log?action=slack.channels", { cookie })).text,
    ) as {
      items: ReadonlyArray<{
        outcome: string;
        target: { kind: string; id: string; label: string };
      }>;
    };
    expect(logged.items.map((item) => [item.outcome, item.target])).toEqual([
      [
        "succeeded",
        {
          kind: "slack",
          id: "channels",
          label:
            "v1 #growth, alerts to #alerts, usage to #usage, deploys to #dplo",
        },
      ],
    ]);
    yield* postedWith("Choose the Slack channels");
    const [audit] = postsAbout("Choose the Slack channels");
    expect([audit?.channel, audit?.text]).toEqual([
      growthChannel,
      "Operator action succeeded: Choose the Slack channels, by chooser@example.test",
    ]);
    expect(audit?.body).not.toMatch(/#growth|#alerts|#usage|#dplo|set up/);
    // The sign-up from before the choice was never posted.
    expect(postsAbout("New sign-up: chooser@example.test")).toEqual([]);
    for (const post of posted) {
      expect(post.body).not.toContain(slackToken);
    }
  }),
  timeout,
);

test(
  "a sign-up is posted to the usage channel with how it was let in, and a refused one is not",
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
    expect(posts.map((post) => post.channel)).toEqual([usageChannel]);
    // Posted as a message of its own, through chat.postMessage.
    expect(
      posts.map((post) => [post.method, post.threadTs, post.broadcast]),
    ).toEqual([["chat.postMessage", undefined, undefined]]);
    expect(posts[0]?.text).toBe(
      "New sign-up: ada@example.test (Ada Lovelace), on the deployment's sign-up list",
    );
    expect(posts[0]?.blocks.map((block) => block.type)).toEqual([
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
    expect(post?.channel).toBe(usageChannel);
    expect(post?.body).toContain(first.id);
    for (const sent of posted) {
      expect(sent.channel).not.toBe(alertsChannel);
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
      query: {},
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
    const texts = yield* postedWithAll([
      "First webhook into production",
      "First delivery from production",
    ]);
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
    // second webhook's notices would have been, though the queue may hand
    // them over in any order.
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
    yield* postedWithAll([
      "First webhook into production",
      "First delivery from production",
      "First machine linked to production",
    ]);

    const about = postsAbout(environment.id);
    expect(
      about
        .map((post) => post.text)
        .map((text) => text.split(" in Compilers")[0])
        .sort(),
    ).toEqual([
      "First delivery from production",
      "First machine linked to production",
      "First webhook into production",
    ]);
    for (const post of about) {
      expect(post.channel).toBe(usageChannel);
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

test(
  "a sign-up starts a thread: the workspace made and its first webhook reply in it, and its first message lists them",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const session = yield* signUp("noether@example.test", "Emmy Noether");
    const [first] = yield* callsWhere("the sign-up", (post) =>
      post.body.includes("New sign-up: noether@example.test"),
    );
    if (first === undefined) return yield* Effect.die("nothing posted");
    expect([first.method, first.channel, first.threadTs]).toEqual([
      "chat.postMessage",
      usageChannel,
      undefined,
    ]);

    const noether = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(session),
      ),
    });

    // The sign-up's thread is kept only once Slack has answered its post,
    // and a workspace handled before then, by another invocation, is a
    // message of its own. So "Rings" is made only once the thread is
    // proved kept: by a workspace made first that replied in it, and whose
    // note is on the first message. One that came too soon is passed over,
    // and another is made.
    let probes = 0;
    yield* Effect.gen(function* () {
      probes += 1;
      const name = `Warm-up ${probes}`;
      yield* noether.workspaces.create({ payload: { name } });
      const [probe] = yield* callsWhere(
        `the workspace ${name}`,
        (post) =>
          post.method === "chat.postMessage" &&
          post.body.includes(`New workspace: ${name},`),
      );
      if (probe?.threadTs !== first.ts) {
        return yield* Effect.fail(`${name} was not posted in the thread`);
      }
      yield* editedWith(first.ts, `Made workspace ${name}`);
    }).pipe(Effect.retry({ times: 4 }));

    const workspace = yield* noether.workspaces.create({
      payload: { name: "Rings" },
    });
    const [made] = yield* callsWhere("the workspace", (post) =>
      post.body.includes("New workspace: Rings"),
    );
    expect([
      made?.method,
      made?.channel,
      made?.threadTs,
      made?.broadcast,
    ]).toEqual(["chat.postMessage", usageChannel, first.ts, false]);
    yield* editedWith(first.ts, "Made workspace Rings");

    const environment = yield* noether.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    yield* Stack.post(ingestUrl, environment.slug, "/stripe");
    const [webhook] = yield* callsWhere(
      "the first webhook",
      (post) =>
        post.method === "chat.postMessage" &&
        post.body.includes("First webhook into production in Rings"),
    );
    expect([webhook?.channel, webhook?.threadTs, webhook?.broadcast]).toEqual([
      usageChannel,
      first.ts,
      false,
    ]);
    const [edit] = (yield* editedWith(
      first.ts,
      "First webhook into production in Rings",
    )).slice(-1);
    // The first message as it was posted, with each milestone under it.
    expect(edit?.channel).toBe(usageChannel);
    expect(edit?.text).toBe(first.text);
    expect(
      blocksOf(edit?.body ?? "{}")
        .slice(-2)
        .map((block) => block.elements?.[0]?.text),
    ).toEqual([
      "Made workspace Rings",
      "First webhook into production in Rings",
    ]);
    for (const post of postsAbout("Rings")) {
      expect(post.body).not.toContain(session);
      expect(post.body).not.toContain(password);
    }
  }),
  timeout,
);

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
    // Every one awaited: the queue may hand them over in any order.
    const audited = [
      "Failed sign-in to the control plane: operator@example.test",
      "Operator signed in to the control plane: operator@example.test",
      "Operator action succeeded: Allow an address to sign up (turing@example.test), by operator@example.test",
      "Operator action succeeded: Suspend an environment (production in Machines), by operator@example.test",
      "Operator action succeeded: Disable an account (turing@example.test), by operator@example.test",
      "Operator action failed: Disable an account (operator@example.test), by operator@example.test",
    ];
    const texts = yield* postedWithAll(audited);

    for (const text of audited) {
      expect(texts).toContain(text);
    }

    const [suspendPost] = postsAbout("Suspend an environment");
    expect(suspendPost?.channel).toBe(growthChannel);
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
      expect(post.channel).toBe(growthChannel);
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

/**
 * Runs one of the notifier's cron triggers now, through the local
 * runtime's route for it (`/cdn-cgi/handler/scheduled`), as Cloudflare
 * runs it on its schedule. The expressions are the notifier's own
 * (`apps/notifier/src/Jobs.ts`): the route runs only a handler whose
 * expression it names exactly.
 */
const runCron = (cron: string) =>
  Effect.gen(function* () {
    const { notifierUrl } = yield* stack;
    const response = yield* HttpClient.get(
      `${notifierUrl}/cdn-cgi/handler/scheduled?${new URLSearchParams({ cron })}`,
    );
    expect(response.status).toBe(200);
  });

const everyFiveMinutes = "*/5 * * * *";
const hourly = "10 * * * *";
const daily = "10 8 * * *";

test(
  "the canary going quiet is posted to the alerts channel once, and its return after",
  Effect.gen(function* () {
    canaryHeard.quietSince = new Date(Date.now() - 20 * 60_000);
    yield* runCron(everyFiveMinutes);
    yield* postedWith("The canary may have stopped");
    // Still quiet: within its cool-down, it is not said again.
    yield* runCron(everyFiveMinutes);

    canaryHeard.quietSince = null;
    yield* runCron(everyFiveMinutes);
    yield* postedWith("The canary is reporting again");

    const quiet = messagesAbout("The canary may have stopped");
    expect(quiet).toHaveLength(1);
    const [first] = quiet;
    if (first === undefined) return yield* Effect.die("nothing posted");
    expect(first.channel).toBe(alertsChannel);
    // It starts a thread.
    expect(first.threadTs).toBeUndefined();
    expect(first.text).toBe(
      "The canary may have stopped: it last checked what it sent 20 minutes ago",
    );
    // Its return replies in it, shown in the channel too, and the first
    // message is edited to say it is over.
    const back = messagesAbout("The canary is reporting again");
    expect(
      back.map((post) => [post.channel, post.threadTs, post.broadcast]),
    ).toEqual([[alertsChannel, first.ts, true]]);
    const over = yield* editedWith(first.ts, "Over at ");
    expect(over.map((post) => [post.channel, post.text])).toEqual([
      [alertsChannel, first.text],
    ]);
    for (const post of [...quiet, ...back, ...over]) {
      expect(post.body).not.toContain(canaryToken);
      expect(post.body).not.toContain(String(canary.port));
    }
  }),
  timeout,
);

test(
  "the daily digest is posted to the usage channel, with what there is in all",
  Effect.gen(function* () {
    yield* runCron(daily);
    yield* postedWith("Daily digest");

    const [digest] = postsAbout("Daily digest");
    expect(digest?.channel).toBe(usageChannel);
    // Everything this file made, it made in this hour, after the day the
    // digest covers: there are people and workspaces in all.
    const details = blocksOf(digest?.body ?? "{}").at(-1)?.elements?.[0]?.text;
    expect(details).toMatch(
      /^In all: \d+ people, \d+ workspaces?, \d+ environments?/,
    );
    expect(digest?.body).not.toContain(password);
  }),
  timeout,
);

test(
  "every hourly check reads what it needs from the stack's own databases",
  Effect.gen(function* () {
    const { notifierLog } = yield* stack;
    yield* runCron(hourly);
    const ran = yield* Effect.suspend(() =>
      Effect.map(notifierLog, (log) =>
        log.includes("the hourly checks ran") ? log : undefined,
      ),
    ).pipe(
      Effect.flatMap((log) =>
        log === undefined
          ? Effect.fail("the hourly checks have not run")
          : Effect.succeed(log),
      ),
      Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_500 }),
    );
    expect(ran).toContain(
      "durablehooks.notice.checks: sign-up-burst,volume-spike,failure-spike,storage,reports-not-recorded,stuck-action",
    );
    expect(ran).not.toContain("could not run");
  }),
  timeout,
);

test(
  "an error in another Worker is posted to the alerts channel once as new, then counted, and rolled up within the hour",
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
    const signedIn = yield* toAdmin("/api/auth/sign-in/email", {
      json: { email: "operator@example.test", password },
    });
    expect(signedIn.status).toBe(200);
    const { cookie } = signedIn;

    // A destination that answers 503: a failed attempt, recorded, which
    // is the product working and no error of ours.
    const session = (yield* Schema.decodeUnknownEffect(Token)(
      yield* (yield* auth(apiUrl, "/sign-in/email", {
        email: "operator@example.test",
        password,
      })).json,
    )).token;
    const tenant = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(session),
      ),
    });
    const workspace = yield* tenant.workspaces.create({
      payload: { name: "Broken destinations" },
    });
    const environment = yield* tenant.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "staging" },
    });
    yield* tenant.routing.apply({
      query: {},
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          broken: { url: `http://127.0.0.1:${failing.port}/hooks` },
        },
        connections: [{ source: "github", destination: "broken" }],
      }),
    });
    const { ingestUrl } = yield* stack;
    const [deliveryId] = (yield* Stack.post(
      ingestUrl,
      environment.slug,
      "/github",
    )).deliveries;
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    const attempted = yield* tenant.deliveries
      .get({ params: { environmentId: environment.id, deliveryId } })
      .pipe(
        Effect.flatMap((detail) =>
          detail.attempts.length > 0
            ? Effect.succeed(detail)
            : Effect.fail("not attempted yet"),
        ),
        Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_000 }),
      );
    const outcome = attempted.attempts[0]?.outcome;
    expect(outcome?._tag === "Responded" && outcome.status).toBe(503);

    canaryHeard.refuses = true;
    const first = yield* toAdmin("/v1/canary", { cookie });
    expect(first.status).toBe(502);
    // Local workerd's traces name no script, so the Worker is "a Worker"
    // here; deployed, it is the admin Worker's name.
    const texts = yield* postedWith("New error in a Worker");
    // Seen again: counted, not posted again.
    for (let n = 0; n < 2; n++) {
      expect((yield* toAdmin("/v1/canary", { cookie })).status).toBe(502);
    }
    canaryHeard.refuses = false;

    expect(texts).toContain(
      "New error in a Worker: HTTP 502 on `GET /v1/canary` (1 time)",
    );
    // The two seen after it reach the queue in their own time, and a
    // roll-up says what was counted since the last: the roll-ups between
    // them say both, however they fell.
    // The roll-up replies in the error's thread, under the post that said
    // it was new, with how many more times.
    const [said] = postsAbout("New error");
    const canaryLine = /^Still happening: (\d+) more times? in the last hour$/;
    const countOf = (post: Posted) =>
      post.threadTs === said?.ts
        ? Number(canaryLine.exec(post.text)?.[1] ?? 0)
        : 0;
    // The hourly job, run until its roll-ups have said both: the job says
    // in its log once it has rolled up, and the errors seen again reach
    // the notifier when their traces do, which nothing announces.
    const { notifierLog } = yield* stack;
    const rollUps = Effect.map(
      notifierLog,
      (log) => log.split("the errors were rolled up").length - 1,
    );
    const rolledUp = yield* Effect.gen(function* () {
      const before = yield* rollUps;
      yield* runCron(hourly);
      yield* Stack.eventually(
        rollUps,
        (count) => count > before,
        "the hourly job did not roll up",
      );
      const posts = postsAbout("Still happening").filter(
        (post) => countOf(post) > 0,
      );
      const total = posts.reduce((sum, post) => sum + countOf(post), 0);
      return total >= 2
        ? posts
        : yield* Effect.fail("not rolled up yet" as const);
    }).pipe(Effect.retry({ times: 100 }));

    // One new error, the canary's: the destination's 503 made none, and
    // its notices would have reached the queue before the canary's did.
    const fresh = postsAbout("New error");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.channel).toBe(alertsChannel);
    expect(fresh[0]?.threadTs).toBeUndefined();
    expect(
      rolledUp.map((post) => [post.channel, post.threadTs, post.broadcast]),
    ).toEqual(rolledUp.map(() => [alertsChannel, fresh[0]?.ts, false]));
    // No roll-up of it was a message of its own.
    expect(postsAbout("Still happening in the last hour")).toEqual([]);
    expect(rolledUp.reduce((sum, post) => sum + countOf(post), 0)).toBe(2);
    expect(postsAbout("/hooks")).toEqual([]);
    for (const post of [...fresh, ...rolledUp]) {
      expect(post.body).not.toContain(canaryToken);
      expect(post.body).not.toContain(String(canary.port));
      for (const part of cookie.split("; ")) {
        expect(post.body).not.toContain(part.split("=")[1] ?? part);
      }
    }
  }),
  { timeout: 180_000 },
);

/**
 * The notices queue's name in this stage, from Alchemy's state: random,
 * as on every stage but `prod`.
 */
const noticeQueueName = () => {
  const directory = join(
    StageFiles.alchemy,
    "state",
    "Durablehooks",
    Test.defaultStage(),
  );
  const names = readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => {
      const state = JSON.parse(readFileSync(join(directory, file), "utf8")) as {
        attr?: { queueName?: unknown };
      };
      const name = state.attr?.queueName;
      return typeof name === "string" && name.includes("noticeseu")
        ? [name]
        : [];
    });
  if (names.length !== 1) {
    throw new Error(`not one notices queue in the state: ${names.join(", ")}`);
  }
  return names[0] as string;
};

/** What CI's script prints for a deploy's notice, with these values. */
const deployNotice = (
  kind: "started" | "ended",
  outcome = "",
  runId = "12345678901",
) => {
  const ran = Bun.spawnSync(
    [
      "bash",
      new URL("../../.github/scripts/deploy-notice.sh", import.meta.url)
        .pathname,
      kind,
    ],
    {
      env: {
        PATH: process.env["PATH"] ?? "",
        STAGE: "prod",
        SHA: "3f9c2a17b0e4d5c6a7b8c9d0e1f2a3b4c5d6e7f8",
        SUBJECT: "Fix the pager <!here>",
        ACTOR: "ada",
        RUN_ID: runId,
        RUN_URL: `https://github.com/durablehooks/durablehooks/actions/runs/${runId}`,
        AT: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        OUTCOME: outcome,
        HINT: "",
      },
    },
  );
  expect(ran.exitCode).toBe(0);
  return JSON.parse(ran.stdout.toString()) as unknown;
};

/**
 * Hands the notifier's queue handler one message with this body, as the
 * queue would: the local runtime's route for a queue event
 * (`/cdn-cgi/handler/queue`), with the stage's notices queue named.
 */
const handOver = (body: unknown) =>
  Effect.gen(function* () {
    const { notifierUrl } = yield* stack;
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`${notifierUrl}/cdn-cgi/handler/queue`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          queue: noticeQueueName(),
          messages: [
            {
              id: `deploy-${Math.random().toString(36).slice(2)}`,
              timestamp: Date.now(),
              attempts: 1,
              body,
            },
          ],
        }),
      ),
    );
    expect(response.status).toBe(200);
  });

test(
  "a deploy, told as CI tells it, is one message in the deploys channel, edited to how it ended, with the end replying under it",
  Effect.gen(function* () {
    yield* handOver(deployNotice("started"));
    const [first] = yield* callsWhere(
      "the deploy's start",
      (post) =>
        post.method === "chat.postMessage" &&
        post.text.startsWith("Deployment to prod started"),
    );
    if (first === undefined) return yield* Effect.die("nothing posted");
    expect([first.channel, first.threadTs, first.text]).toEqual([
      deploysChannel,
      undefined,
      "Deployment to prod started: `3f9c2a1` Fix the pager &lt;!here&gt;, pushed by ada",
    ]);

    yield* handOver(deployNotice("ended", "success"));
    const [reply] = yield* callsWhere(
      "the deploy's end",
      (post) =>
        post.method === "chat.postMessage" &&
        post.text.startsWith("prod deployed"),
    );
    expect([reply?.channel, reply?.threadTs, reply?.broadcast]).toEqual([
      deploysChannel,
      first.ts,
      false,
    ]);
    const [edit] = yield* editedWith(first.ts, "Deployed at ");
    expect(edit?.text).toBe(first.text);
    expect(edit?.channel).toBe(deploysChannel);
    // One message for the deploy in the channel.
    expect(
      messagesAbout("Deployment to prod started").filter(
        (post) => post.threadTs === undefined,
      ),
    ).toHaveLength(1);
  }),
  timeout,
);

test(
  "channels chosen again are used within half a minute, and the change's own notice goes to them at once",
  Effect.gen(function* () {
    const cookie = yield* operatorSignedIn("chooser@example.test");
    const chosen = yield* choose(cookie, {
      expectedRevision: 1,
      growth: launchesChannel,
      alerts: null,
    });
    expect(chosen.status).toBe(200);

    const [audit] = yield* callsWhere(
      "the change's notice",
      (post) =>
        post.channel === launchesChannel &&
        post.text.includes("Choose the Slack channels"),
    );
    expect(audit?.channel).toBe(launchesChannel);

    const stale = yield* choose(cookie, {
      expectedRevision: 1,
      growth: growthChannel,
      alerts: null,
      deploys: deploysChannel,
    });
    expect(stale.status).toBe(409);
    expect(JSON.parse(stale.text)).toMatchObject({
      _tag: "SlackChannelsChanged",
    });
    const partial = yield* toAdmin("/v1/settings/slack", {
      cookie,
      method: "PUT",
      json: {
        expectedRevision: 2,
        growth: growthChannel,
        alerts: null,
        reason: "old form",
      },
    });
    expect(partial.status).toBe(400);
    const latest = decodeSettings(
      (yield* toAdmin("/v1/settings/slack", { cookie })).text,
    );
    expect(latest.choice).toMatchObject({
      revision: 2,
      growth: { id: launchesChannel },
      deploys: null,
    });
    // A sign-up after it goes to the new channel, once the notifier has
    // read the choice again: within its 30 seconds.
    yield* signUp("lovelace@example.test", "Ada Lovelace");
    const [signedUp] = yield* callsWhere(
      "the sign-up after the change",
      (post) => post.text.startsWith("New sign-up: lovelace@example.test"),
    );
    expect(signedUp?.channel).toBe(launchesChannel);
  }),
  { timeout: 180_000 },
);

test(
  "a deploy that changes channels posts its result only in the new channel and leaves the old start untouched",
  Effect.gen(function* () {
    const cookie = yield* operatorSignedIn("chooser@example.test");
    const route = (expectedRevision: number, deploys: string) =>
      choose(cookie, {
        expectedRevision,
        growth: launchesChannel,
        alerts: null,
        usage: usageChannel,
        deploys,
      });
    expect((yield* route(2, deploysChannel)).status).toBe(200);
    const runId = "12345678902";
    yield* handOver(deployNotice("started", "", runId));
    const [start] = yield* callsWhere(
      "start with a link to live status",
      (post) =>
        post.body.includes(runId) &&
        post.body.includes("Check deployment status"),
    );
    expect(start?.channel).toBe(deploysChannel);
    expect((yield* route(3, growthChannel)).status).toBe(200);
    yield* handOver(deployNotice("ended", "failure", runId));
    expect(
      postsAbout(runId).map((post) => [
        post.method,
        post.channel,
        post.threadTs,
      ]),
    ).toEqual([
      ["chat.postMessage", deploysChannel, undefined],
      ["chat.postMessage", growthChannel, undefined],
    ]);
    expect(
      posted.filter(
        (post) => post.method === "chat.update" && post.ts === start?.ts,
      ),
    ).toHaveLength(0);
    expect(messagesAbout(runId).at(-1)?.text).toContain("failed to deploy");
  }),
  timeout,
);

test(
  "turning off only Deploys preserves a missing Usage channel and records the change",
  Effect.gen(function* () {
    const cookie = yield* operatorSignedIn("chooser@example.test");
    const stop = {
      expectedRevision: 4,
      growth: launchesChannel,
      alerts: null,
      usage: usageChannel,
      deploys: null,
    };
    usageListed = false;
    try {
      const before = decodeSettings(
        (yield* toAdmin("/v1/settings/slack", { cookie })).text,
      );
      expect(
        before.channels.channels?.some(
          (channel) => channel.id === usageChannel,
        ),
      ).toBe(false);
      if (before.choice === null) return yield* Effect.die("No saved channels");
      expect(before.choice.deploys?.id).toBe(growthChannel);
      // Changing another route must still validate all selected channels.
      expect(
        (yield* choose(cookie, { ...stop, growth: growthChannel })).status,
      ).toBe(400);
      expect(
        (yield* choose(cookie, { ...stop, usage: outsideChannel })).status,
      ).toBe(400);
      const stopped = yield* choose(cookie, stop, "Pause deployment updates");
      expect(stopped.status).toBe(200);
      expect((yield* choose(cookie, stop)).status).toBe(409);
      const after = decodeSettings(
        (yield* toAdmin("/v1/settings/slack", { cookie })).text,
      );
      expect(after.choice).toEqual({
        ...before.choice,
        revision: 5,
        deploys: null,
      });
      const log = yield* toAdmin("/v1/log?action=slack.channels", { cookie });
      expect(log.text).toContain("Pause deployment updates");
      expect(log.text).toContain(
        "v5 #launches, alerts there too, usage to #usage, deploys off",
      );
      const runId = "12345678903";
      yield* handOver(deployNotice("started", "", runId));
      yield* handOver(deployNotice("ended", "success", runId));
      expect(postsAbout(runId)).toEqual([]);
      expect(
        (yield* choose(cookie, {
          ...stop,
          expectedRevision: 5,
          deploys: deploysChannel,
        })).status,
      ).toBe(400);
    } finally {
      usageListed = true;
    }
  }),
  timeout,
);

test(
  "Deploys stays off when Slack cannot list channels or accept the confirmation in Default",
  Effect.gen(function* () {
    const cookie = yield* operatorSignedIn("chooser@example.test");
    const saved = {
      growth: alertsChannel,
      alerts: null,
      usage: usageChannel,
      deploys: deploysChannel,
    };
    expect(
      (yield* choose(cookie, { ...saved, expectedRevision: 5 })).status,
    ).toBe(200);
    yield* callsWhere(
      "the initial confirmation",
      (post) =>
        post.channel === alertsChannel &&
        post.text.includes("Choose the Slack channels"),
    );
    listingFailed = true;
    try {
      const read = Effect.gen(function* () {
        return decodeSettings(
          (yield* toAdmin("/v1/settings/slack", { cookie })).text,
        );
      });
      const before = yield* read;
      expect(before.channels._tag).toBe("Failed");
      expect(before.choice?.revision).toBe(6);
      const stop = { ...saved, deploys: null, expectedRevision: 6 };
      expect((yield* choose(cookie, { ...stop, usage: null })).status).toBe(
        502,
      );
      expect(
        (yield* choose(cookie, stop, "Stop during Slack outage")).status,
      ).toBe(200);
      yield* Effect.suspend(() =>
        rejectedConfirmations.length > 0
          ? Effect.void
          : Effect.fail("waiting for the refused confirmation"),
      ).pipe(
        Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1500 }),
      );
      expect(rejectedConfirmations).toEqual([alertsChannel]);
      expect((yield* read).choice).toMatchObject({
        revision: 7,
        deploys: null,
        growth: { id: alertsChannel },
        usage: { id: usageChannel },
      });
      const log = yield* toAdmin("/v1/log?action=slack.channels", { cookie });
      expect(log.text).toContain("Stop during Slack outage");
    } finally {
      listingFailed = false;
    }
  }),
  timeout,
);
