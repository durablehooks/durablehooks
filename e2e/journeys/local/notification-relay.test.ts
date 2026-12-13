/** Real provider signatures through ingest, the application's mapping, publish,
 * queue, signed HTTP and Slack client. Only Slack and the senders are local fixtures. */
import { expect } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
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
  delivery: Schema.Struct({ status: Schema.String }),
  attempts: Schema.Array(Schema.Unknown),
});
const Page = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, eventType: Schema.String }),
  ),
});
journey(
  "GitHub and Polar Sandbox publish safe Slack notices with dedupe and recovery",
  Effect.gen(function* () {
    const local = yield* OpenStack;
    const environment = yield* Names.environment;
    const github = yield* Names.word(32);
    const polar = randomBytes(32);
    const dh = yield* Dh.make({
      local,
      environment,
      env: {
        GITHUB_SECRET: github,
        POLAR_SECRET: "whsec_" + polar.toString("base64"),
      },
    });
    const port = yield* Ports.free;
    const base = "http://127.0.0.1:" + port;
    const repository = "example-org/example-repo";
    yield* dh.write(
      "durablehooks.config.ts",
      "export default " +
        JSON.stringify({
          sources: { github: { verify: "github" }, polar: { verify: "polar" } },
          destinations: {
            gh: { url: base + "/github" },
            billing: { url: base + "/polar" },
            "team.slack": {
              url: base + "/notify",
              events: ["github.notice", "polar.notice"],
              retries: 0,
            },
          },
          connections: [
            { source: "github", destination: "gh" },
            { source: "polar", destination: "billing" },
          ],
        }),
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    for (const source of ["github", "polar"])
      expect(
        (yield* dh.run(
          "secrets",
          "set",
          source,
          "--from-env",
          source.toUpperCase() + "_SECRET",
        )).code,
      ).toBe(0);
    const key = (name: string) =>
      Effect.map(dh.run("secrets", "reveal", "--destination", name), (r) =>
        r.stdout.trim(),
      );
    let outage = true;
    const posts: unknown[] = [];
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
            if (outage) return new Response(null, { status: 503 });
            posts.push(await request.json());
            return Response.json({
              ok: true,
              channel: "C0123456789",
              ts: "1700000000.000001",
            });
          },
        }),
      ),
      (s) => Effect.promise(() => s.stop(true)),
    );
    const marker = "notification-" + environment;
    const app = yield* Supervised.start({
      name: "notification-relay",
      command: process.execPath,
      args: [join(Repository.root, "dogfood/src/RelayServer.ts"), marker],
      marker,
      ports: [port],
      cwd: dh.workDir,
      env: Supervised.scrubbedEnvironment({
        DOGFOOD_DEV_PORT: String(port),
        DOGFOOD_SLACK_API_URL: slack.url.origin,
        DOGFOOD_GITHUB_REPOSITORY: repository,
        DOGFOOD_ENVIRONMENT_ID: environment,
        DOGFOOD_SLACK_CHANNEL: "C0123456789",
        DOGFOOD_SIGNING_SECRET: yield* key("team.slack"),
        GITHUB_DESTINATION_SECRET: yield* key("gh"),
        POLAR_DESTINATION_SECRET: yield* key("billing"),
        DURABLEHOOKS_API_URL: local.apiUrl,
      }),
    });
    yield* app.line(/Notification relay ready/, "30 seconds");
    const settled = (id: string, status: string) =>
      eventually(
        Effect.flatMap(dh.json(Detail, "deliveries", "get", id), (d) =>
          holds(status, d, (v) => v.delivery.status === status),
        ),
        { what: status, within: "15 seconds" },
      );
    const pr = JSON.stringify({
      action: "opened",
      repository: { full_name: repository },
      number: 42,
      pull_request: { number: 42, title: "<!channel>" },
    });
    const send = dh.json(
      Accepted,
      "send",
      "github",
      "-d",
      pr,
      "-H",
      "x-github-event: pull_request",
      "-H",
      "x-hub-signature-256: sha256=" +
        createHmac("sha256", github).update(pr).digest("hex"),
    );
    const outgoing = dh.json(Page, "requests", "list", "--origin", "outgoing");
    const delivery = (id: string) =>
      Effect.map(
        dh.json(
          Schema.Array(
            Schema.Struct({ delivery: Schema.Struct({ id: Schema.String }) }),
          ),
          "requests",
          "deliveries",
          id,
        ),
        (list) => list[0]!.delivery.id,
      );
    yield* settled((yield* send).deliveries[0]!, "delivered");
    const failed = yield* delivery((yield* outgoing).items[0]!.id);
    yield* settled(failed, "failed");
    outage = false;
    expect((yield* dh.run("deliveries", "replay", failed)).code).toBe(0);
    expect((yield* settled(failed, "delivered")).attempts).toHaveLength(2);
    yield* settled((yield* send).deliveries[0]!, "delivered");
    const body = JSON.stringify({
      type: "subscription.active",
      data: { email: "private@example.test" },
    });
    const time = Math.floor(Date.now() / 1000);
    const mac = createHmac("sha256", polar)
      .update("sandbox_42." + time + "." + body)
      .digest("base64");
    for (const _ of [1, 2]) {
      const received = yield* dh.json(
        Accepted,
        "send",
        "polar",
        "-d",
        body,
        "-H",
        "webhook-id: sandbox_42",
        "-H",
        "webhook-timestamp: " + time,
        "-H",
        "webhook-signature: v1," + mac,
      );
      yield* settled(received.deliveries[0]!, "delivered");
    }
    const events = (yield* outgoing).items;
    expect(events.map((e) => e.eventType)).toEqual([
      "polar.notice",
      "github.notice",
    ]);
    yield* settled(yield* delivery(events[0]!.id), "delivered");
    expect(posts).toMatchObject([
      { text: "Pull request #42 opened" },
      { text: "Subscription activated" },
    ]);
    expect(JSON.stringify(posts)).not.toMatch(
      /!channel|private@example|xoxb|whsec_/,
    );
  }),
);
