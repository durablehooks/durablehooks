/**
 * Two owners on the same deployment, each with their own environment and
 * data. One tries to reach the other's.
 *
 * The documented promise: tenancy is workspaces and environments
 * (docs/definition.md, "Tenancy"), and another tenant's rows are not in the
 * database being queried ("Architecture"). A refusal never says whether the
 * thing exists: to someone without access, an environment that is not
 * theirs and one that was never created look the same (AGENTS.md, "Who may
 * do what"; the rules' own module comment). So every refusal here is
 * compared with the answer to a made-up identifier, and must be the same,
 * status and words.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import { journey } from "../../support/Journey.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const alice = Owner.once();
const bob = Owner.once();

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);
const Issued = Schema.Struct({ key: Schema.Struct({ id: Schema.String }) });
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

const madeUp = {
  environment: "env_01M8F9MCJBW473FFFN7ETJA5S0",
  workspace: "ws_01M8F9MCJBW473FFFN7ETJA5S0",
  request: "req_01M8F9MCJBW473FFFN7ETJA5S0",
  delivery: "dlv_01M8F9MCJBW473FFFN7ETJA5S0",
  key: "key_01M8F9MCJBW473FFFN7ETJA5S0",
};

/** Alice's environment, routed to Acme, with one webhook delivered and a key. */
const alicesData = Effect.gen(function* () {
  const acme = yield* Acme;
  const owner = yield* alice;
  const place = yield* owner.environment("private");
  const dh = yield* owner.cli();
  const receiver = yield* Names.receiver("alice");
  yield* dh.write(
    "durablehooks.config.ts",
    `export default ${JSON.stringify({
      destinations: { app: { url: acme.hook(receiver) } },
      connections: [{ source: "stripe", destination: "app" }],
    })};\n`,
  );
  expect((yield* dh.run("-e", place.id, "apply")).code).toBe(0);
  const emitted = yield* acme.emitStripe({
    to: `${owner.ingest(place)}/stripe`,
  });
  const [answer] = emitted.answers;
  const accepted = yield* Schema.decodeUnknownEffect(Accepted)(
    answer !== undefined && "body" in answer ? answer.body : "",
  );
  const key = yield* dh.json(
    Issued,
    "-e",
    place.id,
    "keys",
    "create",
    "alice-ci",
  );
  return {
    owner,
    dh,
    place,
    request: accepted.id,
    delivery: accepted.deliveries[0] ?? "",
    key: key.key.id,
  };
});

journey(
  "one owner cannot read another's requests, deliveries, routing or keys, and is told exactly what a made-up identifier gets",
  Effect.gen(function* () {
    const theirs = yield* alicesData;
    const dh = yield* (yield* bob).cli();
    const pairs = [
      [
        ["-e", theirs.place.id, "requests", "list"],
        ["-e", madeUp.environment, "requests", "list"],
      ],
      [
        ["-e", theirs.place.id, "requests", "get", theirs.request],
        ["-e", madeUp.environment, "requests", "get", madeUp.request],
      ],
      [
        ["-e", theirs.place.id, "deliveries", "list"],
        ["-e", madeUp.environment, "deliveries", "list"],
      ],
      [
        ["-e", theirs.place.id, "deliveries", "get", theirs.delivery],
        ["-e", madeUp.environment, "deliveries", "get", madeUp.delivery],
      ],
      [
        ["-e", theirs.place.id, "routing"],
        ["-e", madeUp.environment, "routing"],
      ],
      [
        ["-e", theirs.place.id, "keys", "list"],
        ["-e", madeUp.environment, "keys", "list"],
      ],
      [
        ["-e", theirs.place.id, "keys", "revoke", theirs.key],
        ["-e", madeUp.environment, "keys", "revoke", madeUp.key],
      ],
      [
        ["environments", "list", "-w", theirs.owner.workspace.id],
        ["environments", "list", "-w", madeUp.workspace],
      ],
      [
        ["environments", "create", "mine", "-w", theirs.owner.workspace.id],
        ["environments", "create", "mine", "-w", madeUp.workspace],
      ],
    ];
    const answers = yield* Effect.forEach(
      pairs,
      ([real = [], fake = []]) =>
        Effect.map(
          Effect.all([dh.run(...real), dh.run(...fake)], {
            concurrency: 2,
          }),
          ([refused, unknown]) => ({ real, refused, unknown }),
        ),
      { concurrency: "unbounded" },
    );
    for (const { real, refused, unknown } of answers) {
      expect({ command: real, code: refused.code }).toEqual({
        command: real,
        code: 1,
      });
      expect(refused.stdout).toBe("");
      expect(refused.stderr).not.toContain(theirs.place.name);
      expect({ command: real, said: refused.stderr }).toEqual({
        command: real,
        said: unknown.stderr,
      });
    }

    // The same through the API: status and body.
    const { api } = yield* bob;
    const routes = [
      [
        `/v1/environments/${theirs.place.id}`,
        `/v1/environments/${madeUp.environment}`,
      ],
      [
        `/v1/environments/${theirs.place.id}/requests/${theirs.request}`,
        `/v1/environments/${madeUp.environment}/requests/${madeUp.request}`,
      ],
      [
        `/v1/environments/${theirs.place.id}/deliveries/${theirs.delivery}`,
        `/v1/environments/${madeUp.environment}/deliveries/${madeUp.delivery}`,
      ],
      [
        `/v1/environments/${theirs.place.id}/routing`,
        `/v1/environments/${madeUp.environment}/routing`,
      ],
      [
        `/v1/environments/${theirs.place.id}/keys`,
        `/v1/environments/${madeUp.environment}/keys`,
      ],
      [
        `/v1/workspaces/${theirs.owner.workspace.id}/environments`,
        `/v1/workspaces/${madeUp.workspace}/environments`,
      ],
    ];
    for (const [real = "", fake = ""] of routes) {
      const refused = yield* api("GET", real);
      const unknown = yield* api("GET", fake);
      expect({
        route: real,
        status: refused.status,
        body: refused.text,
      }).toEqual({
        route: real,
        status: unknown.status,
        body: unknown.text,
      });
      expect(refused.status).toBe(403);
    }
    // Nothing of Alice's changed: her key still works.
    const keys = yield* theirs.dh.json(
      Schema.Array(Schema.Struct({ revokedAt: Schema.NullOr(Schema.String) })),
      "-e",
      theirs.place.id,
      "keys",
      "list",
    );
    expect(keys).toEqual([{ revokedAt: null }]);
  }),
);

journey(
  "one owner cannot apply routing in another's environment",
  Effect.gen(function* () {
    const theirs = yield* alicesData;
    const { api, cli } = yield* bob;
    const dh = yield* cli();
    const before = yield* theirs.dh.run(
      "-e",
      theirs.place.id,
      "routing",
      "--json",
    );
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { mine: { url: "http://localhost:9/hooks/stolen" } },
        connections: [{ source: "stripe", destination: "mine" }],
      })};\n`,
    );
    const refused = yield* dh.run("-e", theirs.place.id, "apply");
    const unknown = yield* dh.run("-e", madeUp.environment, "apply");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe(unknown.stderr);

    const definition = {
      destinations: { mine: { url: "http://localhost:9/hooks/stolen" } },
      connections: [{ source: "stripe", destination: "mine" }],
    };
    const put = yield* api(
      "PUT",
      `/v1/environments/${theirs.place.id}/routing`,
      definition,
    );
    const putUnknown = yield* api(
      "PUT",
      `/v1/environments/${madeUp.environment}/routing`,
      definition,
    );
    expect({ status: put.status, body: put.text }).toEqual({
      status: putUnknown.status,
      body: putUnknown.text,
    });
    expect(put.status).toBe(403);
    expect(
      yield* theirs.dh.run("-e", theirs.place.id, "routing", "--json"),
    ).toEqual(before);
  }),
);

journey(
  "a webhook sent to one environment's address never appears in another's",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const theirs = yield* alicesData;
    const mine = yield* bob;
    const mineDh = yield* mine.cli();
    const place = yield* mine.environment("mine");
    expect(place.slug).not.toBe(theirs.place.slug);

    const sent = yield* acme.emit({
      to: `${theirs.owner.ingest(theirs.place)}/github`,
      json: { only: "alice" },
    });
    expect(sent.answers).toMatchObject([{ status: 200 }]);
    const aliceSees = yield* theirs.dh.json(
      Page,
      "-e",
      theirs.place.id,
      "requests",
      "list",
    );
    expect(aliceSees.items).toHaveLength(2);
    for (const environment of [place, mine.production]) {
      const bobSees = yield* mineDh.json(
        Page,
        "-e",
        environment.id,
        "requests",
        "list",
      );
      expect(bobSees.items).toEqual([]);
    }
  }),
);
