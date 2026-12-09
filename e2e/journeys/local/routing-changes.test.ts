/**
 * A developer changes where a source goes, by editing the config file and
 * applying it again.
 *
 * The documented promise: the config file is the whole of an environment's
 * routing (README, "Against a deployed stack"), and `dh apply` makes it the
 * environment's routing, replacing what was there (`dh apply --help`). So a
 * connection taken out of the file is gone: later webhooks are not sent
 * there, and what was already delivered stays as it was. `dh routing`
 * shows the routing in force. A file that is not valid is checked by Schema
 * when applied (docs/definition.md, "Local config file"), so it is refused,
 * says what is wrong, and changes nothing. That includes a destination's
 * `timeoutSeconds` outside 1 to 30 (README, "Against a deployed stack").
 *
 * The API is the product's first interface (docs/definition.md, "Agents":
 * API-first), so the same refusal is checked there, for a program that does
 * not go through `dh`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { gap, journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** `dh routing --json` and `dh apply --json`. */
const Routing = Schema.Struct({
  version: Schema.Number,
  definition: Schema.Struct({
    destinations: Schema.Record(
      Schema.String,
      Schema.Struct({
        url: Schema.String,
        timeoutSeconds: Schema.optionalKey(Schema.Number),
      }),
    ),
    connections: Schema.Array(
      Schema.Struct({ source: Schema.String, destination: Schema.String }),
    ),
  }),
});

const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({ id: Schema.String, status: Schema.String }),
  attempts: Schema.Array(Schema.Struct({ number: Schema.Number })),
});

const configFile = (definition: unknown) =>
  `export default ${JSON.stringify(definition, null, 2)};\n`;

/** An environment, a receiver, and a `dh` in a project of its own. */
const setUp = Effect.gen(function* () {
  const open = yield* OpenStack;
  const acme = yield* Acme;
  const environment = yield* Names.environment;
  const receiver = yield* Names.receiver("app");
  const dh = yield* Dh.make({ local: open, environment });
  const send = (source: string) =>
    Effect.gen(function* () {
      const emitted = yield* acme.emit({
        to: `${open.ingestUrl}/in/${environment}/${source}`,
        json: { source },
      });
      return yield* Accepted.of(emitted);
    });
  return { open, acme, environment, receiver, dh, send };
});

journey(
  "a connection taken out of the config file stops later webhooks going there, and leaves earlier deliveries as they were",
  Effect.gen(function* () {
    const { acme, receiver, dh, send } = yield* setUp;
    const destinations = { app: { url: acme.hook(receiver) } };

    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations,
        connections: [{ source: "stripe", destination: "app" }],
      }),
    );
    const first = yield* dh.json(Routing, "apply");
    expect(first.version).toBe(1);
    const before = yield* send("stripe");
    expect(before.deliveries).toHaveLength(1);
    const [delivered = ""] = before.deliveries;
    expect(
      (yield* acme.received(receiver, { wait: 1, timeout: 30_000 })).count,
    ).toBe(1);
    const settled = yield* eventually(
      Effect.flatMap(
        dh.json(DeliveryDetail, "deliveries", "get", delivered),
        (found) =>
          holds("delivered", found, (d) => d.delivery.status === "delivered"),
      ),
      { what: "the first delivery to be delivered", within: "30 seconds" },
    );

    // The same file without the connection.
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({ destinations, connections: [] }),
    );
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain(
      "No connections: webhooks are stored, not delivered.",
    );
    const now = yield* dh.json(Routing, "routing");
    expect(now.version).toBe(2);
    expect(now.definition.connections).toEqual([]);
    expect((yield* dh.run("routing")).stdout).toContain("No connections:");

    const after = yield* send("stripe");
    expect(after.deliveries).toEqual([]);
    expect(
      yield* dh.json(DeliveryDetail, "deliveries", "get", delivered),
    ).toEqual(settled);
    const listed = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(Schema.Struct({ id: Schema.String })),
      }),
      "deliveries",
      "list",
    );
    expect(listed.items.map((item) => item.id)).toEqual([delivered]);
    expect((yield* acme.received(receiver)).count).toBe(1);
  }),
);

journey(
  "a config file that is not valid is refused with what is wrong, and the routing in force is unchanged",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* setUp;
    const good = {
      destinations: { app: { url: acme.hook(receiver) } },
      connections: [{ source: "stripe", destination: "app" }],
    };
    yield* dh.write("durablehooks.config.ts", configFile(good));
    const inForce = yield* dh.json(Routing, "apply");

    const broken = [
      {
        definition: {
          ...good,
          connections: [{ source: "stripe", destination: "ap" }],
        },
        says: 'connection stripe -> ap: there is no destination "ap"',
      },
      {
        definition: { ...good, destinations: { app: { url: "not a url" } } },
        says: 'Expected an http or https URL\n  at ["destinations"]["app"]["url"]',
      },
    ];
    for (const { definition, says } of broken) {
      const file = yield* dh.write("broken.config.ts", configFile(definition));
      const refused = yield* dh.run("apply", "--config", file);
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toContain(says);
      expect(refused.stderr).not.toContain("    at ");
    }
    expect(yield* dh.json(Routing, "routing")).toEqual(inForce);
  }),
);

journey(
  "a destination's timeout outside 1 to 30 seconds is refused, naming the destination and the range, and the routing in force is unchanged",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* setUp;
    const url = acme.hook(receiver);
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations: { app: { url, timeoutSeconds: 10 } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    );
    const inForce = yield* dh.json(Routing, "apply");

    for (const timeoutSeconds of [0, 31, 2.5]) {
      const file = yield* dh.write(
        "broken.config.ts",
        configFile({
          destinations: { app: { url }, slow: { url, timeoutSeconds } },
          connections: [{ source: "stripe", destination: "slow" }],
        }),
      );
      const refused = yield* dh.run("apply", "--config", file);
      expect(refused.code).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toContain(
        "a whole number of seconds from 1 to 30",
      );
      expect(refused.stderr).toContain(
        '["destinations"]["slow"]["timeoutSeconds"]',
      );
    }
    expect(yield* dh.json(Routing, "routing")).toEqual(inForce);
  }),
);

journey(
  "a config file that leaves out a destination added since it was applied is refused with the lines to add, applied with them, or with --force",
  Effect.gen(function* () {
    // The docs' routing page, "When the config file is behind": applying
    // a file that leaves out what was added one at a time would remove it,
    // so `dh apply` refuses the file, changes nothing, and prints the
    // lines to add; with them it applies, and `--force` replaces routing
    // with the file as it is.
    const { open, acme, environment, receiver, dh } = yield* setUp;
    const file = {
      destinations: { app: { url: acme.hook(receiver) } },
      connections: [{ source: "stripe", destination: "app" }],
    };
    yield* dh.write("durablehooks.config.ts", configFile(file));
    expect((yield* dh.json(Routing, "apply")).version).toBe(1);

    // Added one at a time, as the dashboard does.
    const billing = acme.hook(yield* Names.receiver("billing"));
    const connected = yield* Http.send(
      "POST",
      `${open.apiUrl}/v1/environments/${environment}/routing/connections`,
      { json: { source: "github", destination: "billing", url: billing } },
    );
    expect(connected.status).toBe(200);
    const ahead = yield* dh.json(Routing, "routing");
    expect(ahead.version).toBe(2);

    const refused = yield* dh.run("apply");
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain(
      [
        "Routing refused (unchanged): durablehooks.config.ts leaves out what was added since it was last applied.",
        "Add to destinations:",
        `    billing: { url: ${JSON.stringify(billing)} },`,
        "Add to connections:",
        '    { source: "github", destination: "billing" },',
        "Or replace routing, removing them: dh apply --force",
      ].join("\n"),
    );
    expect(yield* dh.json(Routing, "routing")).toEqual(ahead);

    // With what it said to add, the file applies and nothing is lost.
    const whole = {
      destinations: { ...file.destinations, billing: { url: billing } },
      connections: [
        ...file.connections,
        { source: "github", destination: "billing" },
      ],
    };
    const kept = yield* dh.write("whole.config.ts", configFile(whole));
    const applied = yield* dh.json(Routing, "apply", "--config", kept);
    expect(applied.definition).toEqual(whole);

    // Added again, and replaced by the file as it is.
    const again = yield* Http.send(
      "POST",
      `${open.apiUrl}/v1/environments/${environment}/routing/connections`,
      { json: { source: "shopify", destination: "billing" } },
    );
    expect(again.status).toBe(200);
    expect((yield* dh.run("apply", "--config", kept)).code).toBe(1);
    const forced = yield* dh.json(
      Routing,
      "apply",
      "--config",
      kept,
      "--force",
    );
    expect(forced.definition).toEqual(whole);
  }),
);

journey(
  "the API refuses routing that is not valid with a message that names the problem",
  Effect.gen(function* () {
    const { open, environment } = yield* setUp;
    const refused = yield* Http.send(
      "PUT",
      `${open.apiUrl}/v1/environments/${environment}/routing`,
      {
        json: {
          destinations: { app: { url: "http://localhost:9/hooks/app" } },
          connections: [{ source: "stripe", destination: "ap" }],
        },
      },
    );
    expect(refused.status).toBe(400);
    yield* gap(() => expect(refused.text).toContain("ap"));
  }),
  {
    failing:
      "the API answers 400 with an empty body: nothing says what is wrong (the same for every request it cannot decode)",
  },
);
