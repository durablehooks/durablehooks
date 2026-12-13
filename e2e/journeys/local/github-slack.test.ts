/** Run the standalone GitHub destination as a developer would. A listener
 * needs an explicit replay after Slack fails. A direct route retries on its
 * own. Both keep the original attempts and suppress duplicate posts. */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { Accepted } from "../../support/Accepted.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Ports from "../../support/Ports.ts";
import * as Repository from "../../support/Repository.ts";
import * as Supervised from "../../support/Supervised.ts";

const Detail = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String, via: Schema.String }),
  attempts: Schema.Array(
    Schema.Struct({
      outcome: Schema.Struct({ status: Schema.optionalKey(Schema.Number) }),
    }),
  ),
});

journey(
  "GitHub to Slack through dh listen, replay and automatic HTTP retry",
  Effect.gen(function* () {
    const local = yield* OpenStack;
    const environment = yield* Names.environment;
    const secret = yield* Names.word(32);
    const repository = "example-org/example-repo";
    const dh = yield* Dh.make({
      local,
      environment,
      env: { GITHUB_WEBHOOK_SECRET: secret },
    });
    const port = yield* Ports.free;
    const url = `http://127.0.0.1:${port}/github`;
    const route = Effect.fn("GitHubSlack.route")(function* (listen: boolean) {
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          sources: { github: { verify: "github" } },
          destinations: { slack: listen ? { url, via: "listen" } : { url } },
          connections: [{ source: "github", destination: "slack" }],
        })};\n`,
      );
      expect((yield* dh.run("apply")).code).toBe(0);
    });
    // Set up the destination before registering a source, as in the runbook.
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { slack: { url, via: "listen" } },
        connections: [],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    const key = yield* dh.run("secrets", "reveal", "--destination", "slack");
    expect(key.code).toBe(0);
    // Start the real, independent stack with its own local D1 state. Slack
    // alternates between an outage and acceptance for the two delivery paths.
    let calls = 0;
    const posts: Array<unknown> = [];
    const slack = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            if (
              new URL(request.url).pathname !== "/chat.postMessage" ||
              request.headers.get("authorization") !== "Bearer xoxb-local"
            )
              return new Response(null, { status: 403 });
            if (++calls % 2 === 1) return new Response(null, { status: 503 });
            posts.push(await request.json());
            return Response.json({
              ok: true,
              channel: "C0123456789",
              ts: `1700000000.00000${posts.length}`,
            });
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    );
    const stage = `e2e_dogfood_${yield* Names.word(8)}`;
    // Keep .alchemy in the disposable project, including the local database.
    symlinkSync(
      join(Repository.root, "dogfood"),
      join(dh.workDir, "dogfood"),
      "dir",
    );
    const app = yield* Supervised.start({
      name: "dogfood",
      command: process.execPath,
      args: [
        join(Repository.root, "node_modules/alchemy/bin/cli.js"),
        "dev",
        "dogfood/dogfood.run.ts",
        "--stage",
        stage,
      ],
      marker: `--stage ${stage}`,
      ports: [port],
      cwd: dh.workDir,
      env: Supervised.scrubbedEnvironment({
        ALCHEMY_DEV_PORT: String(yield* Ports.free),
        DOGFOOD_DEV_PORT: String(port),
        DOGFOOD_SLACK_API_URL: slack.url.origin,
        DOGFOOD_GITHUB_REPOSITORY: repository,
        DOGFOOD_ENVIRONMENT_ID: environment,
        DOGFOOD_SLACK_CHANNEL: "C0123456789",
        DOGFOOD_SIGNING_SECRET: key.stdout.trim(),
      }),
    });
    yield* app.line(/\bDone: \d+ succeeded/, "60 seconds");
    yield* route(true);
    expect(
      (yield* dh.run(
        "secrets",
        "set",
        "github",
        "--from-env",
        "GITHUB_WEBHOOK_SECRET",
      )).code,
    ).toBe(0);
    const listener = yield* dh.start("listen", "--local", "--json");
    yield* listener.line(/^Listening to /, "30 seconds");

    const send = Effect.fn("GitHubSlack.send")(function* (number: number) {
      const body = JSON.stringify({
        action: "opened",
        repository: { full_name: repository },
        number,
        pull_request: { number, id: number, draft: false },
      });
      const signature = createHmac("sha256", secret).update(body).digest("hex");
      const result = yield* dh.json(
        Accepted,
        "send",
        "github",
        "-d",
        body,
        "-H",
        "x-github-event: pull_request",
        "-H",
        `x-hub-signature-256: sha256=${signature}`,
      );
      expect(result.deliveries).toHaveLength(1);
      return result.deliveries[0]!;
    });
    const settled = Effect.fn("GitHubSlack.settled")(function* (
      id: string,
      status: string,
      count: number,
    ) {
      const detail = yield* eventually(
        Effect.flatMap(dh.json(Detail, "deliveries", "get", id), (value) =>
          holds(
            status,
            value,
            (d) => d.delivery.status === status && d.attempts.length === count,
          ),
        ),
        {
          what: `${id} to be ${status} after ${count} attempts`,
          within: "15 seconds",
        },
      );
      return {
        via: detail.delivery.via,
        statuses: detail.attempts.map((attempt) => attempt.outcome.status),
      };
    });
    const id = yield* send(42);
    expect(yield* settled(id, "failed", 1)).toEqual({
      via: "listen",
      statuses: [503],
    });
    // The listener says nothing retries it, and how to replay it here,
    // on stderr, so its --json output stays one outcome per line.
    const [, replay = ""] = yield* listener.line(
      /^No automatic retry through dh listen\. Once fixed: (.+)$/,
      "15 seconds",
    );
    expect(replay).toBe(`dh deliveries replay ${id} -e ${environment} --local`);
    for (const count of [2, 3]) {
      expect((yield* dh.run(...replay.split(" ").slice(1))).code).toBe(0);
      const result = yield* settled(id, "delivered", count);
      expect(result.statuses).toEqual(
        count === 2 ? [503, 204] : [503, 204, 204],
      );
    }
    // A fresh provider delivery for the same PR has a different webhook-id.
    expect((yield* settled(yield* send(42), "delivered", 1)).statuses).toEqual([
      204,
    ]);
    yield* route(false);
    const direct = yield* settled(yield* send(43), "delivered", 2);
    expect(direct).toEqual({ via: "dispatch", statuses: [503, 204] });
    expect(calls).toBe(4);
    expect(posts).toMatchObject([
      { channel: "C0123456789", text: "Pull request #42 opened" },
      { channel: "C0123456789", text: "Pull request #43 opened" },
    ]);
  }),
);
