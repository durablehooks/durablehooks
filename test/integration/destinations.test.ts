/**
 * Where the cloud may send, through the stack (`DestinationAddress.ts` in
 * the routing context, `DURABLEHOOKS_DESTINATIONS`), on a stack deployed
 * with `public`, as every deployed stage is: routing that names
 * `localhost` is refused when it is applied, naming the destination and
 * its `url`, while a destination `via: "listen"` there is still accepted;
 * a destination connected one at a time is held to the same rule,
 * `via: "listen"` included; and routing stored before the rule, which
 * still names `localhost`, is refused again at send by the dispatcher,
 * which sends nothing and records why on the attempt. An alert webhook is
 * held to the same rule: refused when it is set, and one set before is
 * posted nothing by the alerter.
 *
 * Routing "stored before" is what a deployment that once allowed `any`
 * holds. It is written past the API's check by `ObjectProbe`, straight to
 * the environment's object, as stored routing is, so the file deploys
 * once. That `any` delivers to `localhost` is every other file's stack.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { RoutingDefinitionWire } from "@durablehooks/environment/EnvironmentRpc";
import { DestinationName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Redacted, Schema } from "effect";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used. Sent
// as a deployed stage sends: to public addresses
// only, in a lane of its own (`Lanes.ts`), with `ObjectProbe`.
const { test, stack } = Stack.make();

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

/** How the alerter says it refused an alert to a webhook not public. */
const refusedAlert = "the webhook is not a public address";

test(
  "a destination on localhost is refused with public: at apply, at connect unless a machine sends to it, and again at send for routing stored before",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl, probeUrl, alerterLog } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    const local = `http://localhost:${receiver.port}`;

    // Routing stored before the rule, which names localhost, and an alert
    // webhook on this machine set before it too: written straight to the
    // object, as a deployment that once allowed `any` holds them.
    const environmentId = yield* Stack.newEnvironment;
    const storedBefore = yield* Stack.probe(
      probeUrl,
      `/environments/${environmentId}/routing`,
      Schema.encodeSync(RoutingDefinitionWire)(
        routingTo({ url: `${local}/before` }),
      ),
    );
    const webhookBefore = yield* Stack.probe(
      probeUrl,
      `/environments/${environmentId}/alert-webhook`,
      { url: `${local}/alert` },
    );
    expect(storedBefore.status).toBe(200);
    expect(webhookBefore.status).toBe(200);
    const stored = yield* api.routing.get({ params: { environmentId } });
    expect(String(stored.definition.destinations[app]?.url)).toBe(
      `${local}/before`,
    );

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
          target: {
            source: "stripe",
            destination: "app",
            url: `${local}/connected`,
          },
          verify: "none",
        },
      })
      .pipe(Effect.flip);
    expect(connectRefused).toMatchObject({
      _tag: "InvalidDestination",
      kind: "this-machine",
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
        target: {
          source: "stripe",
          destination: "app",
          url: `${local}/connected`,
          via: "listen",
        },
        verify: "none",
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
    expect(arrived).toEqual([]);

    // (e) An alert webhook is held to the same rule: refused when it is
    // set, without quoting it, and the one set before is posted nothing:
    // the alerter takes the test alert, refuses it, and says why.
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
    const said = yield* Stack.eventually(
      alerterLog,
      (log) => log.includes(refusedAlert),
      "the alerter did not refuse the alert",
    );
    expect(said).not.toContain(`${local}/alert`);
    expect(arrived).toEqual([]);
  }),
  Stack.timeout,
);
