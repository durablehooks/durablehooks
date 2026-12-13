/**
 * A developer changes where a source goes, by editing the config file and
 * applying it again, while a teammate connects things one at a time.
 *
 * The documented promise: the config file is the whole of an environment's
 * routing (README, "Against a deployed stack"), and `dh apply` makes it the
 * environment's routing, replacing what was there (`dh apply --help`). So a
 * connection taken out of the file is gone: later webhooks are not sent
 * there, and what was already delivered stays as it was. `dh routing`
 * shows the routing in force. What was connected one at a time since the
 * file was last applied (the dashboard's Add destination, the API's
 * connect) is not removed by a file that leaves it out: `dh apply` refuses
 * it, changes nothing and prints the lines to add; with them it applies,
 * and `--force` replaces routing with the file as it is (/docs/routing,
 * "When the config file is behind").
 *
 * Proven a layer down: a file that is not valid (a connection to no
 * destination, a URL that is not one, a `timeoutSeconds` outside 1 to 30)
 * refused with what is wrong and nothing sent (`apps/cli/test/Program.test.ts`,
 * `apps/cli/test/ConfigFile.test.ts`, `contexts/routing/test`); the API's
 * empty 400 for routing it cannot decode, a known gap
 * (`test/integration/deliver.test.ts`).
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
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
  "a connection taken out of the config file stops later webhooks going there and leaves earlier deliveries as they were; a file that leaves out what was connected since is refused with the lines to add, applied with them, or with --force",
  Effect.gen(function* () {
    const { open, acme, environment, receiver, dh, send } = yield* setUp;
    const destinations = { app: { url: acme.hook(receiver) } };

    // 1. stripe goes to the app, and a webhook is delivered there.
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations,
        connections: [{ source: "stripe", destination: "app" }],
      }),
    );
    const preview = yield* dh.json(
      Schema.Struct({
        confirm: Schema.String,
        changes: Schema.Array(Schema.String),
      }),
      "apply",
      "--preview",
    );
    expect(preview.changes).toContain("+ connection stripe → app");
    expect((yield* dh.json(Routing, "routing")).version).toBe(0);
    expect((yield* dh.run("apply", "--confirm", "wrong")).code).toBe(1);
    expect((yield* dh.run("apply", "--confirm", preview.confirm)).code).toBe(0);
    expect((yield* dh.run("apply", "--confirm", preview.confirm)).code).toBe(1);
    expect((yield* dh.run("doctor")).code).toBe(0);
    const first = yield* dh.json(Routing, "routing");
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

    // 2. The same file without the connection.
    const file = { destinations, connections: [] };
    yield* dh.write("durablehooks.config.ts", configFile(file));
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

    // 3. A destination connected one at a time, as the dashboard does.
    const billing = acme.hook(yield* Names.receiver("billing"));
    const connected = yield* Http.send(
      "POST",
      `${open.apiUrl}/v1/environments/${environment}/routing/connections`,
      {
        json: {
          target: { source: "github", destination: "billing", url: billing },
          verify: "none",
        },
      },
    );
    expect(connected.status).toBe(200);
    const ahead = yield* dh.json(Routing, "routing");
    expect(ahead.version).toBe(3);

    // The file leaves it out: refused, with the lines to add.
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
      destinations: { ...destinations, billing: { url: billing } },
      connections: [{ source: "github", destination: "billing" }],
    };
    const kept = yield* dh.write("whole.config.ts", configFile(whole));
    const withLines = yield* dh.json(Routing, "apply", "--config", kept);
    expect(withLines.definition).toEqual(whole);

    // Added again, and replaced by the file as it is.
    const again = yield* Http.send(
      "POST",
      `${open.apiUrl}/v1/environments/${environment}/routing/connections`,
      {
        json: {
          target: { source: "shopify", destination: "billing" },
          verify: "none",
        },
      },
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
