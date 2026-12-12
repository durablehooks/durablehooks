/** The worker against its real events.js and SQLite behind a D1 facade.
 * Only Slack and the clock are stood in for; deliveries are signed here with
 * node:crypto, independently of the worker's WebCrypto check. */
import { afterEach, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { testDb } from "./test-db.js";
import { handle } from "./worker.js";

const key = randomBytes(32);
const TOKEN = "xoxb-not-a-real-token";
const REQUEST = "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC";
const databases = [];
const now = Date.now();

function environment() {
  const DB = testDb();
  databases.push(DB);
  return {
    DB,
    DURABLEHOOKS_SIGNING_SECRET: "whsec_" + key.toString("base64"),
    DURABLEHOOKS_ENVIRONMENT_ID: "env_test",
    GITHUB_REPOSITORY: "acme/widgets",
    SLACK_BOT_TOKEN: TOKEN,
    SLACK_CHANNEL: "C0123",
  };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

let deliveries = 0;
/** A delivery as Durablehooks sends it: GitHub's body and event header,
 * verified, and signed with Standard Webhooks. */
function delivery(event, payload, options = {}) {
  const {
    age = 0,
    signingKey = key,
    headers = {},
    body = JSON.stringify(payload),
  } = options;
  const id = `msg_${++deliveries}`;
  const time = String(Math.floor((options.now ?? Date.now()) / 1000) - age);
  const signature = createHmac("sha256", signingKey)
    .update(`${id}.${time}.${body}`)
    .digest("base64");
  return new Request("https://receiver.example/github", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": time,
      "webhook-signature": `v1,AAAA v1,${signature}`,
      "x-github-event": event,
      "x-durablehooks-verified": "true",
      "x-durablehooks-request-id": REQUEST,
      ...headers,
    },
    body,
  });
}

const repository = { id: 1, full_name: "acme/widgets" };
const opened = {
  action: "opened",
  number: 42,
  pull_request: {
    number: 42,
    title: "<!channel> look at me",
    user: { type: "User", login: "someone" },
  },
  repository,
};
const run = (id, attempt, conclusion) => ({
  action: "completed",
  workflow_run: {
    id,
    run_number: 7,
    run_attempt: attempt,
    status: "completed",
    conclusion,
    path: ".github/workflows/ci.yml",
    event: "push",
    pull_requests: [],
  },
  repository,
});

const ok = (ts) => Response.json({ ok: true, ts });
/** Slack, answering each post with the next of `answers` (by default a
 * success with a new ts), and recording what was sent. */
function slack(...answers) {
  const posts = [];
  const send = async (url, init) => {
    posts.push({
      url,
      redirect: init.redirect,
      authorization: new Headers(init.headers).get("authorization"),
      body: JSON.parse(init.body),
    });
    const answer = answers.shift();
    return typeof answer === "function"
      ? answer()
      : (answer ?? ok(`1700000000.00000${posts.length}`));
  };
  return { posts, send };
}

test("posts a verified pull request once, however often it is delivered", async () => {
  const env = environment();
  const { posts, send } = slack();
  expect(
    (await handle(delivery("pull_request", opened), env, send)).status,
  ).toBe(204);
  // A replay, and GitHub's own redelivery with a new delivery id.
  expect(
    (await handle(delivery("pull_request", opened), env, send)).status,
  ).toBe(204);
  expect(
    (await handle(delivery("pull_request", opened), env, send)).status,
  ).toBe(204);

  expect(posts).toHaveLength(1);
  const [post] = posts;
  expect(post.url).toBe("https://slack.com/api/chat.postMessage");
  expect(post.redirect).toBe("manual");
  expect(post.authorization).toBe(`Bearer ${TOKEN}`);
  expect(post.body).toEqual({
    channel: "C0123",
    text:
      "Pull request #42 opened\n" +
      "<https://github.com/acme/widgets/pull/42|Open on GitHub> · " +
      `<https://durablehooks.com/app/env/env_test/requests/${REQUEST}|Inspect webhook>`,
    unfurl_links: false,
    unfurl_media: false,
  });
});

test("links to the request only when its id is one of ours", async () => {
  const env = environment();
  const { posts, send } = slack();
  const forged = delivery("pull_request", opened, {
    headers: { "x-durablehooks-request-id": "req_1|<!channel>" },
  });
  expect((await handle(forged, env, send)).status).toBe(204);
  expect(posts[0].body.text).toBe(
    "Pull request #42 opened\n<https://github.com/acme/widgets/pull/42|Open on GitHub>",
  );
});

test("acts on nothing Durablehooks did not sign, GitHub did not verify, or a test sent", async () => {
  const env = environment();
  const { posts, send } = slack();
  const refused = [
    [delivery("pull_request", opened, { age: 301, now }), 401],
    [delivery("pull_request", opened, { age: -301, now }), 401],
    [delivery("pull_request", opened, { signingKey: randomBytes(32) }), 401],
    [
      delivery("pull_request", opened, {
        headers: { "x-durablehooks-verified": "false" },
      }),
      403,
    ],
    [
      delivery("pull_request", opened, {
        headers: { "x-durablehooks-test": "true" },
      }),
      204,
    ],
  ];
  // Signed over one body, sent with another.
  const tampered = delivery("pull_request", opened);
  refused.push([
    new Request(tampered.url, {
      method: "POST",
      headers: tampered.headers,
      body: JSON.stringify({ ...opened, number: 43 }),
    }),
    401,
  ]);
  const unverified = delivery("pull_request", opened);
  unverified.headers.delete("x-durablehooks-verified");
  refused.push([unverified, 403]);
  const unsigned = delivery("pull_request", opened);
  unsigned.headers.delete("webhook-signature");
  refused.push([unsigned, 401]);

  for (const [request, status] of refused) {
    const response = await handle(request, env, send, () => now);
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("acme/widgets");
  }
  expect(posts).toHaveLength(0);
  // The same event, delivered properly, is posted.
  expect(
    (await handle(delivery("pull_request", opened), env, send)).status,
  ).toBe(204);
  expect(posts).toHaveLength(1);
});

test("a post Slack did not take can be replayed, and is then posted once", async () => {
  const env = environment();
  const { posts, send } = slack(
    () =>
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": "7" },
      }),
    () => new Response("oops", { status: 502 }),
    () => Response.json({ ok: false, error: "channel_not_found" }),
    () => Response.json({ ok: false, error: "private_response_text" }),
    () => {
      throw new TypeError("network down");
    },
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example" },
      }),
  );
  const answers = [];
  for (let attempt = 0; attempt < 7; attempt++) {
    const response = await handle(delivery("pull_request", opened), env, send);
    answers.push([
      response.status,
      response.headers.get("retry-after"),
      await response.text(),
    ]);
  }
  expect(answers).toEqual([
    [503, "7", "Slack rate limited"],
    [503, null, "Slack unavailable"],
    [502, null, "Slack refused the message: channel_not_found"],
    [502, null, "Slack refused the message"],
    [503, null, "Slack unreachable"],
    [502, null, "Slack refused the request"],
    [204, null, ""],
  ]);
  expect(
    (await handle(delivery("pull_request", opened), env, send)).status,
  ).toBe(204);
  expect(posts).toHaveLength(7);
});

test("instances share one claim, and take it over only once it has expired", async () => {
  const env = environment();
  const start = Date.now();
  let reached;
  const reachedSlack = new Promise((resolve) => (reached = resolve));
  let answerFirst;
  const first = handle(
    delivery("pull_request", opened),
    env,
    () => {
      reached();
      return new Promise((resolve) => (answerFirst = resolve));
    },
    () => start,
  );
  await reachedSlack;

  const waiting = slack();
  const second = await handle(
    delivery("pull_request", opened),
    env,
    waiting.send,
    () => start + 59_000,
  );
  expect(second.status).toBe(503);
  expect(waiting.posts).toHaveLength(0);

  // The first instance has stopped answering; past its lease another posts.
  const later = slack();
  const third = await handle(
    delivery("pull_request", opened),
    env,
    later.send,
    () => start + 61_000,
  );
  expect(third.status).toBe(204);
  expect(later.posts).toHaveLength(1);

  // The first one failing gives back only its own claim, not the post made since.
  answerFirst(new Response(null, { status: 500 }));
  expect((await first).status).toBe(503);
  const replay = slack();
  expect(
    (await handle(delivery("pull_request", opened), env, replay.send)).status,
  ).toBe(204);
  expect(replay.posts).toHaveLength(0);
});

test("a CI failure opens a thread that only its own recovery replies in", async () => {
  const env = environment();
  const { posts, send } = slack(
    ok("1700000000.000100"),
    ok("1700000000.000200"),
  );

  // A rerun passing with no failure posted says nothing.
  expect(
    (await handle(delivery("workflow_run", run(200, 2, "success")), env, send))
      .status,
  ).toBe(204);
  expect(posts).toHaveLength(0);

  expect(
    (await handle(delivery("workflow_run", run(100, 1, "failure")), env, send))
      .status,
  ).toBe(204);
  expect(posts[0].body.thread_ts).toBeUndefined();
  expect(posts[0].body.text).toStartWith("CI failed on a push: run #7");

  expect(
    (await handle(delivery("workflow_run", run(100, 2, "success")), env, send))
      .status,
  ).toBe(204);
  expect(
    (await handle(delivery("workflow_run", run(100, 2, "success")), env, send))
      .status,
  ).toBe(204);
  expect(posts).toHaveLength(2);
  expect(posts[1].body.thread_ts).toBe("1700000000.000100");
  expect(posts[1].body.text).toStartWith(
    "CI recovered on a push: run #7, attempt 2",
  );
});
