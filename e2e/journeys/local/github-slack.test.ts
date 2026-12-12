/** Run the standalone GitHub destination as a developer would. A listener
 * needs an explicit replay after Slack fails. A direct route retries on its
 * own. Both keep the original attempts and suppress duplicate posts. */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { Accepted } from "../../support/Accepted.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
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
    const script = join(Repository.root, "examples/github-slack/preview.js");
    const app = yield* Supervised.start({
      name: "github-slack",
      command: process.execPath,
      args: [script],
      marker: script,
      uniqueMarker: false,
      cwd: dh.workDir,
      env: {
        KEY_FILE: join(dh.workDir, "signing.key"),
        GITHUB_REPOSITORY: repository,
        DURABLEHOOKS_ENVIRONMENT_ID: environment,
      },
    });
    const [, url] = yield* app.line(
      /^Listening at (http:\/\/127\.0\.0\.1:\d+\/github)$/,
      "10 seconds",
    );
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
    yield* dh.write("signing.key", key.stdout);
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
    for (const count of [2, 3]) {
      expect((yield* dh.run("deliveries", "replay", id)).code).toBe(0);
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
    yield* app.line(/^HTTP 204 · 4 Slack calls · 2 posts$/, "10 seconds");
  }),
);
