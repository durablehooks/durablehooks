/**
 * Where the cloud may send, through the stack (`DestinationAddress.ts` in
 * the routing context, `DURABLEHOOKS_DESTINATIONS`): deployed with `any`,
 * as every other file and `bun run dev` are, a destination on `localhost`
 * is delivered to; deployed again with `public`, as every deployed stage
 * is, the same routing is refused when it is applied, naming the
 * destination and its `url`, while a destination `via: "listen"` there is
 * still accepted; a destination connected one at a time is held to the
 * same rule, `via: "listen"` included; and routing stored before, which still names
 * `localhost`, is refused again at send by the dispatcher, which sends
 * nothing and records why on the attempt. An alert webhook is held to the
 * same rule: refused when it is set, and one set before is posted nothing
 * by the alerter.
 *
 * The setting is read when the stack is planned, so the file deploys the
 * stack twice (`redeploy`) and puts the setting back when it ends.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { DestinationName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Redacted, Schema } from "effect";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";

/** The variable the stack's reach is set by. */
const destinationsSetting = "DURABLEHOOKS_DESTINATIONS";

// Put back when the file ends; set to `public` below, between deploys.
Stack.setting(destinationsSetting, "any");
// Two retries a second apart, so a refused delivery fails in seconds.
Stack.setting("DURABLEHOOKS_RETRY_SECONDS", "1,1");

const { test, stack, redeploy } = Stack.make();

/** The paths the receiver here was sent, in order. */
const arrived: Array<string> = [];
let receiver: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  receiver = Bun.serve({
    port: 0,
    fetch: (request) => {
      arrived.push(new URL(request.url).pathname);
      return new Response("thanks");
    },
  });
});

afterAllBun(() => receiver.stop(true));

const app = DestinationName.make("app");

/** Routing from `stripe` to one destination, `app`. */
const routingTo = (destination: {
  readonly url: string;
  readonly via?: "listen";
}) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: { app: destination },
    connections: [{ source: "stripe", destination: "app" }],
  });

test(
  "a destination on localhost is delivered to with any, and refused with public: at apply, and again at send for routing stored before",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    const local = `http://localhost:${receiver.port}`;

    // With `any`: applied, and delivered.
    const environmentId = yield* Stack.newEnvironment;
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: routingTo({ url: `${local}/before` }),
    });
    const before = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    const [beforeId] = before.deliveries;
    if (beforeId === undefined) throw new Error("no delivery was created");
    const delivered = yield* Stack.settled(api, environmentId, beforeId);
    expect(delivered.delivery.status).toBe("delivered");
    expect(arrived).toEqual(["/before"]);
    // An alert webhook on this machine, taken with `any` too.
    yield* api.alerts.set({
      params: { environmentId },
      payload: { webhookUrl: Redacted.make(`${local}/alert`) },
    });

    // With `public`, as a deployed stage is.
    process.env[destinationsSetting] = "public";
    yield* redeploy;
    const stored = yield* api.routing.get({ params: { environmentId } });

    // (a) The same routing is refused when it is applied, naming the
    // destination and the field, saying how to reach it instead, and the
    // routing in force is unchanged.
    const refused = yield* api.routing
      .apply({
        query: {},
        params: { environmentId },
        payload: routingTo({ url: `${local}/again` }),
      })
      .pipe(Effect.flip);
    expect(refused).toMatchObject({
      _tag: "InvalidDestination",
      destination: "app",
      field: "url",
    });
    expect(refused._tag === "InvalidDestination" && refused.message).toContain(
      'via: "listen"',
    );
    const after = yield* api.routing.get({ params: { environmentId } });
    expect(after.version).toBe(stored.version);
    expect(String(after.definition.destinations[app]?.url)).toBe(
      `${local}/before`,
    );

    // (d) So is the metadata address, and a private network's.
    for (const url of ["http://169.254.169.254/", "http://10.0.0.5/hooks"]) {
      const refusal = yield* api.routing
        .apply({
          query: {},
          params: { environmentId },
          payload: routingTo({ url }),
        })
        .pipe(Effect.flip);
      expect(refusal).toMatchObject({
        _tag: "InvalidDestination",
        destination: "app",
      });
    }

    // (b) A destination a machine sends to may be on localhost: its URL is
    // the developer's machine on purpose.
    const listening = yield* Stack.newEnvironment;
    const listen = yield* api.routing.apply({
      query: {},
      params: { environmentId: listening },
      payload: routingTo({ url: `${local}/listen`, via: "listen" }),
    });
    expect(listen.definition.destinations[app]?.via).toBe("listen");

    // (f) Connecting a destination is held to the same rule: on this
    // machine it is refused, and nothing is stored, unless a machine sends
    // to it.
    const connecting = yield* Stack.newEnvironment;
    const connectRefused = yield* api.routing
      .connect({
        params: { environmentId: connecting },
        payload: {
          source: "stripe",
          destination: "app",
          url: `${local}/connected`,
        },
      })
      .pipe(Effect.flip);
    expect(connectRefused).toMatchObject({
      _tag: "InvalidDestination",
      destination: "app",
      field: "url",
    });
    expect(
      (yield* api.routing.get({ params: { environmentId: connecting } }))
        .version,
    ).toBe(0);
    const connectedListen = yield* api.routing.connect({
      params: { environmentId: connecting },
      payload: {
        source: "stripe",
        destination: "app",
        url: `${local}/connected`,
        via: "listen",
      },
    });
    expect(connectedListen.definition.destinations[app]?.via).toBe("listen");

    // (c) Routing stored before the rule still names localhost: the
    // dispatcher sends nothing there, and each attempt says why.
    const sent = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    const [sentId] = sent.deliveries;
    if (sentId === undefined) throw new Error("no delivery was created");
    const failed = yield* Stack.settled(api, environmentId, sentId);
    expect(failed.delivery.status).toBe("failed");
    expect(failed.attempts.length).toBeGreaterThan(0);
    for (const attempt of failed.attempts) {
      expect(attempt.outcome._tag).toBe("Unreachable");
      expect(attempt.durationMillis).toBe(0);
      const reason =
        attempt.outcome._tag === "Unreachable" ? attempt.outcome.reason : "";
      expect(reason).toStartWith(`Not sent: ${local} is an address`);
      expect(reason).toContain("the next retry goes where routing points");
    }
    expect(arrived).toEqual(["/before"]);

    // (e) An alert webhook is held to the same rule: refused when it is
    // set, without quoting it, and one set before is posted nothing.
    const alertRefused = yield* api.alerts
      .set({
        params: { environmentId },
        payload: { webhookUrl: Redacted.make(`${local}/alert-again`) },
      })
      .pipe(Effect.flip);
    expect(alertRefused).toMatchObject({ _tag: "InvalidWebhookUrl" });
    expect(JSON.stringify(alertRefused)).not.toContain("alert-again");
    const tested = yield* api.alerts.test({ params: { environmentId } });
    expect(tested.channels).toEqual(["webhook"]);
    yield* Effect.sleep("3 seconds");
    expect(arrived).toEqual(["/before"]);
  }),
  { timeout: 300_000 },
);
