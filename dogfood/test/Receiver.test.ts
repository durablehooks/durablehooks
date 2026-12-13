/** Sign independently of the platform and exercise the destination through
 * its public HTTP contract, including the actual Slack client's JSON. */
import { expect } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import { it } from "@durablehooks/testing/it";
import {
  Clock,
  ConfigProvider,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
} from "effect";
import { HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";
import { Ledger, lease } from "@durablehooks/slack/Ledger";
import * as Receiver from "../src/Receiver.ts";
import { read } from "../src/Settings.ts";
import * as Memory from "./Memory.ts";

const repository = { full_name: "acme/widgets", id: 10 };
const opened = {
  action: "opened",
  repository,
  number: 42,
  pull_request: { number: 42, title: "<!channel>" },
};
const requestId = "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC";
const channel = "C0123456789";
const key = randomBytes(32);
const token = "xoxb-test-only";

const setupWith = Effect.fnUntraced(function* (ledger: Layer.Layer<Ledger>) {
  const environment = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
  const { settings, slack } = yield* read.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        DOGFOOD_GITHUB_REPOSITORY: repository.full_name,
        DOGFOOD_ENVIRONMENT_ID: environment,
        DOGFOOD_SLACK_CHANNEL: channel,
        DOGFOOD_SIGNING_SECRET: "whsec_" + key.toString("base64"),
        DOGFOOD_SLACK_BOT_TOKEN: token,
      }),
    ),
  );
  const calls: Array<unknown> = [];
  const answers: Array<Response> = [];
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
          if (new URL(request.url).pathname === "/other")
            return Response.json({ ok: true, channel, ts: "999.9" });
          if (
            request.headers.get("authorization") !== "Bearer " + token ||
            new URL(request.url).pathname !== "/chat.postMessage"
          )
            return new Response(null, { status: 403 });
          calls.push(await request.json());
          return (
            answers.shift() ??
            Response.json({ ok: true, channel, ts: `123.${calls.length}` })
          );
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  );
  const app = HttpRouter.toWebHandler(
    Receiver.routes({
      settings,
      slack: { ...slack, apiUrl: server.url },
    }).pipe(
      HttpRouter.provideRequest(
        Layer.merge(ledger, Layer.succeed(Clock.Clock, yield* Clock.Clock)),
      ),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
  let counter = 0;
  const send = Effect.fn("Test.delivery")(function* (
    options: {
      payload?: unknown;
      event?: string;
      age?: number;
      headers?: Record<string, string>;
      tampered?: boolean;
      wrongKey?: boolean;
    } = {},
  ) {
    const body = JSON.stringify(options.payload ?? opened);
    const id = `dlv_${++counter}`;
    const time = String(
      Math.floor((yield* Clock.currentTimeMillis) / 1000) - (options.age ?? 0),
    );
    const signature = createHmac(
      "sha256",
      options.wrongKey ? randomBytes(32) : key,
    )
      .update(`${id}.${time}.${body}`)
      .digest("base64");
    const request = new Request("http://localhost/github", {
      method: "POST",
      body: options.tampered ? body + " " : body,
      headers: {
        "webhook-id": id,
        "webhook-timestamp": time,
        "webhook-signature": "v1,AAAA v1," + signature,
        "x-github-event": options.event ?? "pull_request",
        "x-durablehooks-verified": "true",
        "x-durablehooks-request-id": requestId,
        ...options.headers,
      },
    });
    return yield* Effect.promise(() => app.handler(request));
  });
  const run = (id: number, success: boolean, attempt = success ? 2 : 1) =>
    send({
      event: "workflow_run",
      payload: {
        action: "completed",
        repository,
        workflow_run: {
          id,
          run_number: 7,
          run_attempt: attempt,
          status: "completed",
          conclusion: success ? "success" : "failure",
          path: ".github/workflows/ci.yml",
          event: "push",
        },
      },
    });
  return { send, run, calls, answers, environment };
});

const setup = setupWith(Memory.layer.pipe(Layer.orDie));

it.live(
  "refuses bad signatures and unverified deliveries, ignores tests and posts the real PR once",
  () =>
    Effect.gen(function* () {
      const { send, calls, environment } = yield* setup;
      for (const bad of [
        { wrongKey: true },
        { age: 305 },
        { age: -305 },
        { tampered: true },
        { headers: { "webhook-signature": "" } },
      ])
        expect((yield* send(bad)).status).toBe(401);
      for (const verdict of ["false", ""])
        expect(
          (yield* send({ headers: { "x-durablehooks-verified": verdict } }))
            .status,
        ).toBe(403);
      expect(
        (yield* send({ headers: { "x-durablehooks-test": "true" } })).status,
      ).toBe(204);
      expect(calls).toHaveLength(0);
      expect((yield* send()).status).toBe(204);
      expect((yield* send()).status).toBe(204);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        channel,
        text: "Pull request #42 opened",
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
          { type: "section", text: { text: "Pull request #42 opened" } },
          {
            type: "context",
            elements: [
              {
                text: "<https://github.com/acme/widgets/pull/42|Open on GitHub>",
              },
              {
                text: `<https://durablehooks.com/app/env/${environment}/requests/${requestId}|Inspect webhook>`,
              },
            ],
          },
        ],
      });
    }),
);

it.live(
  "keeps failed sends replayable without reflecting Slack's response or following redirects",
  () =>
    Effect.gen(function* () {
      const { send, calls, answers } = yield* setup;
      answers.push(
        new Response("private", {
          status: 429,
          headers: { "retry-after": "90" },
        }),
        new Response("private", { status: 502 }),
        Response.json({ ok: false, error: "private_response_text" }),
        new Response(null, { status: 307, headers: { location: "/other" } }),
      );
      for (const status of [503, 503, 502, 502]) {
        const response = yield* send();
        expect(response.status).toBe(status);
        if (calls.length === 1)
          expect(response.headers.get("retry-after")).toBe("90");
        const text = yield* Effect.promise(() => response.text());
        expect(text).not.toContain("private");
        expect(text).not.toContain(token);
      }
      const safe = yield* send({
        headers: { "x-durablehooks-request-id": "req_1|<!channel>" },
      });
      expect(safe.status).toBe(204);
      expect(JSON.stringify(calls.at(-1))).not.toContain("Inspect webhook");
      expect((yield* send()).status).toBe(204);
      expect(calls).toHaveLength(5);
    }),
);

it.live("a passing rerun replies only to a failure for that run", () =>
  Effect.gen(function* () {
    const { run, calls } = yield* setup;
    expect((yield* run(101, true)).status).toBe(204);
    expect(calls).toHaveLength(0);
    expect((yield* run(100, false)).status).toBe(204);
    expect((yield* run(100, true)).status).toBe(204);
    expect((yield* run(100, true)).status).toBe(204);
    expect((yield* run(100, true, 3)).status).toBe(204);
    expect((yield* run(101, false, 3)).status).toBe(204);
    expect((yield* run(101, true, 2)).status).toBe(204);
    expect(calls).toHaveLength(3);
    expect(calls[0]).not.toHaveProperty("thread_ts");
    expect(calls[1]).toMatchObject({
      thread_ts: "123.1",
      text: "CI recovered on a push: run #7, attempt 2",
    });
  }),
);

it.effect(
  "a recovery stalled past its lease cannot follow a newer failure",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_800_000_000_000);
      const snapshot = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const ledger = yield* Ledger;
      let hold = false;
      const { run, calls } = yield* setupWith(
        Layer.succeed(Ledger, {
          ...ledger,
          thread: Effect.fnUntraced(function* (key: string) {
            const result = yield* ledger.thread(key);
            if (hold) {
              hold = false;
              yield* Deferred.succeed(snapshot, undefined);
              yield* Deferred.await(resume);
            }
            return result;
          }),
        }),
      );
      expect((yield* run(100, false)).status).toBe(204);
      hold = true;
      const recovery = yield* run(100, true, 2).pipe(Effect.forkChild);
      yield* Deferred.await(snapshot);
      yield* TestClock.adjust(lease);
      const newer = yield* run(100, false, 3);
      yield* Deferred.succeed(resume, undefined);
      const stale = yield* Fiber.join(recovery);
      expect(newer.status).toBe(204);
      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatchObject({
        text: "CI failed on a push: run #7, attempt 3",
      });
      expect(stale.status).toBe(503);
      expect((yield* run(100, true, 2)).status).toBe(204);
      expect(calls).toHaveLength(2);
    }).pipe(Effect.provide(Memory.layer)),
);

it.effect(
  "a slow read leaves too little time to post and releases the claim for retry",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_800_000_000_000);
      const ledger = yield* Ledger;
      let slow = true;
      const { send, calls } = yield* setupWith(
        Layer.succeed(Ledger, {
          ...ledger,
          thread: Effect.fnUntraced(function* (key: string) {
            if (slow) {
              slow = false;
              yield* TestClock.adjust(
                Duration.subtract(lease, SlackApi.timeout),
              );
            }
            return yield* ledger.thread(key);
          }),
        }),
      );
      expect((yield* send()).status).toBe(503);
      expect(calls).toHaveLength(0);
      expect((yield* send()).status).toBe(204);
      expect(calls).toHaveLength(1);
    }).pipe(Effect.provide(Memory.layer)),
);

const merged = {
  payload: {
    ...opened,
    action: "closed",
    pull_request: { number: 42, merged: true },
  },
};

it.live("two events racing to open a thread leave exactly one root", () =>
  Effect.gen(function* () {
    const { send, calls } = yield* setup;
    const results = yield* Effect.all([send(), send(merged)], {
      concurrency: 2,
    });
    for (const [i, result] of results.entries()) {
      if (result.status === 503)
        expect((yield* send(i === 0 ? {} : merged)).status).toBe(204);
      else expect(result.status).toBe(204);
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toHaveProperty("thread_ts");
    expect(calls[1]).toMatchObject({ thread_ts: "123.1" });
  }),
);

it.live("a deleted Slack parent is forgotten before retrying the reply", () =>
  Effect.gen(function* () {
    const { send, calls, answers } = yield* setup;
    expect((yield* send()).status).toBe(204);
    answers.push(Response.json({ ok: false, error: "thread_not_found" }));
    expect((yield* send(merged)).status).toBe(503);
    expect((yield* send(merged)).status).toBe(204);
    expect((yield* send()).status).toBe(204);
    expect(calls).toHaveLength(3);
    expect(calls[1]).toMatchObject({ thread_ts: "123.1" });
    expect(calls[2]).not.toHaveProperty("thread_ts");
  }),
);
