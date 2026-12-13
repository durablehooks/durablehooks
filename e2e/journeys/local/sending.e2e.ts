/** The dashboard takes a new publisher from an empty list to a delivered
 * event, and a verified GitHub request to a Slack post without a relay. */
import { createHmac } from "node:crypto";
import { expect } from "e2e";
import { Effect, Schema } from "effect";
import { Accepted } from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import { browserJourney, press } from "../../support/BrowserJourney.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { OpenStack, start } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

browserJourney(
  "add a subscriber and send without typing IDs or leaving Outgoing events",
  (page) =>
    Effect.gen(function* () {
      const stack = yield* OpenStack;
      const acme = yield* Acme;
      const receiver = yield* Names.receiver("outgoing");
      const environment = yield* Names.environment;
      yield* page.navigate(
        stack.webUrl + "/app/env/" + environment + "/requests?origin=outgoing",
      );
      yield* page.says("Copy setup for agent");
      yield* press(page, "Set up manually");
      yield* page.fill("input[name=recipient]", "Acme Ltd");
      yield* page.fill("input[name=url]", acme.hook(receiver));
      yield* page.fill("input[name=type]", "invoice.paid");
      yield* page.click("input[name=confirmed]");
      yield* press(page, "Add subscriber");
      yield* page.says("acme-ltd.main is subscribed");
      yield* press(page, "Send event");
      yield* page.says("1 endpoint · acme-ltd.main");
      yield* page.click("input[name=confirmed]");
      yield* press(page, "Send event");
      yield* page.says("View event");
      const arrived = (yield* acme.received(receiver, {
        wait: 1,
        timeout: 15000,
      })).requests[0];
      expect(
        Buffer.from(arrived?.bodyBase64 ?? "", "base64").toString(),
      ).toContain('"type":"invoice.paid"');
    }),
);

const accepted = Schema.decodeUnknownSync(Schema.fromJsonString(Accepted));
const status = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ delivery: Schema.Struct({ status: Schema.String }) }),
  ),
);
browserJourney(
  "create a GitHub route, inspect both directions and reject direct Slack publication",
  (page) =>
    Effect.gen(function* () {
      const environment = yield* Names.environment;
      const secret = yield* Names.word(32);
      const channel = "C0123456789";
      let unavailable = true;
      const posts: string[] = [];
      const slack = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            async fetch(request) {
              if (
                request.headers.get("authorization") !== "Bearer xoxb-local" ||
                new URL(request.url).pathname !== "/chat.postMessage"
              )
                return new Response(null, { status: 403 });
              if (unavailable) return new Response(null, { status: 503 });
              posts.push(await request.text());
              return Response.json({ ok: true, channel, ts: "120.01" });
            },
          }),
        ),
        (server) => Effect.promise(() => server.stop(true)),
      );
      // A dedicated local stage keeps the test bot unavailable to other journeys.
      const stack = yield* start({
        signIn: false,
        env: {
          DH_ACTION_ENVIRONMENT: environment,
          DH_ACTION_REPOSITORY: "acme/widgets",
          DH_ACTION_CHANNEL: channel,
          DH_ACTION_GITHUB_SECRET: secret,
          DH_ACTION_SOURCE: "github",
          DH_ACTION_SLACK_FIXTURE: slack.url.href,
        },
      });
      const api = stack.apiUrl + "/v1/environments/" + environment;
      const other =
        stack.apiUrl + "/v1/environments/" + (yield* Names.environment);
      expect((yield* Http.send("GET", other + "/routing")).text).not.toContain(
        channel,
      );
      expect(
        (yield* Http.send("PUT", api + "/routing", {
          json: {
            sources: { github: { verify: "github" } },
            destinations: {},
            connections: [],
          },
        })).status,
      ).toBe(200);
      expect(
        (yield* Http.send("PUT", api + "/sources/github/secret", {
          json: { secret },
        })).status,
      ).toBe(200);
      yield* page.navigate(
        stack.webUrl +
          "/app/env/" +
          environment +
          "/connections?section=routes",
      );
      yield* press(page, "Preview route");
      yield* page.says(channel);
      yield* page.says("Pull request #42 opened");
      expect(posts).toHaveLength(0);
      yield* press(page, "Create route");
      yield* page.says("View outgoing events");
      const body = {
        action: "opened",
        number: 42,
        pull_request: { number: 42, title: "<!channel>" },
        repository: { full_name: "acme/widgets" },
      };
      expect(
        (yield* Http.send("POST", api + "/sources/github/test", {
          json: { body: JSON.stringify(body) },
        })).status,
      ).toBe(409);
      const send = Http.send(
        "POST",
        stack.ingestUrl + "/in/" + environment + "/github",
        {
          json: body,
          headers: {
            "x-github-event": "pull_request",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", secret)
                .update(JSON.stringify(body))
                .digest("hex"),
          },
        },
      );
      const settled = (receipt: string, want: string, base = api) =>
        eventually(
          Effect.flatMap(
            Http.send(
              "GET",
              base + "/deliveries/" + accepted(receipt).deliveries[0],
            ),
            (r) =>
              holds(want, status(r.text).delivery.status, (s) => s === want),
          ),
          { what: want, within: "15 seconds" },
        );
      const first = yield* send;
      yield* settled(first.text, "delivered");
      // The transformation succeeded independently of the Slack outage.
      const published = yield* Http.send(
        "GET",
        api + "/requests?origin=outgoing",
      );
      const outgoing = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            items: Schema.Array(Schema.Struct({ id: Schema.String })),
          }),
        ),
      )(published.text);
      expect(outgoing.items).toHaveLength(1);
      const deliveries = yield* Http.send(
        "GET",
        api + "/requests/" + outgoing.items[0]?.id + "/deliveries",
      );
      const delivery = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Array(
            Schema.Struct({ delivery: Schema.Struct({ id: Schema.String }) }),
          ),
        ),
      )(deliveries.text)[0]?.delivery.id;
      if (!delivery)
        return yield* Effect.die("Expected an outgoing Slack delivery");
      const receipt = JSON.stringify({
        id: outgoing.items[0]?.id,
        deliveries: [delivery],
      });
      yield* settled(receipt, "failed");
      unavailable = false;
      expect(
        (yield* Http.send("POST", api + "/deliveries/" + delivery + "/replay"))
          .status,
      ).toBe(200);
      yield* settled(receipt, "delivered");
      yield* eventually(
        Effect.suspend(() =>
          holds("one Slack post", posts.length, (n) => n === 1),
        ),
        { what: "Slack post", within: "15 seconds" },
      );
      yield* settled((yield* send).text, "delivered");
      yield* page.activate("link", "View outgoing events");
      yield* page.says("github.notice");
      yield* page.click("[data-slot=row-link]");
      yield* page.activate("link", "View incoming event");
      yield* page.activate("link", "View outgoing event");
      yield* page.says("View incoming event");
      const forged = {
        recipient: "team",
        id: "github:pr:43:opened",
        type: "github.notice",
        data: {
          key: "github:pr:43:opened",
          text: "Forged",
          url: "https://github.com/acme/widgets/pull/43",
        },
      };
      const post = yield* Http.send("POST", api + "/events", {
        json: forged,
        headers: { "x-durablehooks-parent": accepted(first.text).id },
      });
      yield* settled(post.text, "failed");
      const copied = yield* Http.send("GET", api + "/routing");
      const { definition } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ definition: Schema.Json })),
      )(copied.text);
      expect(
        (yield* Http.send("PUT", other + "/routing", { json: definition }))
          .status,
      ).toBe(200);
      expect(
        (yield* Http.send("PUT", other + "/sources/github/secret", {
          json: { secret },
        })).status,
      ).toBe(200);
      const outside = yield* Http.send(
        "POST",
        stack.ingestUrl + "/in/" + other.split("/").at(-1) + "/github",
        {
          json: body,
          headers: {
            "x-github-event": "pull_request",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", secret)
                .update(JSON.stringify(body))
                .digest("hex"),
          },
        },
      );
      yield* settled(outside.text, "failed", other);
      // A workspace writer can rotate the source key but cannot enroll it for the bot.
      const replacement = yield* Names.word(32);
      expect(
        (yield* Http.send("PUT", api + "/sources/github/secret", {
          json: { secret: replacement },
        })).status,
      ).toBe(200);
      const changed = { ...body, number: 44, pull_request: { number: 44 } };
      const unauthorized = yield* Http.send(
        "POST",
        stack.ingestUrl + "/in/" + environment + "/github",
        {
          json: changed,
          headers: {
            "x-github-event": "pull_request",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", replacement)
                .update(JSON.stringify(changed))
                .digest("hex"),
          },
        },
      );
      yield* settled(unauthorized.text, "failed");
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain("Pull request #42 opened");
      expect(posts[0]).not.toContain("<!channel>");
    }),
);
