/**
 * An owner routes a hosted environment to their app, and a provider's
 * webhook reaches it; they try it out with `dh send`. A second environment
 * of the same workspace is kept apart, and an address that names no
 * environment takes nothing.
 *
 * The documented promise: `dh apply` acts on the environment login
 * selected (README, "Against a deployed stack"), and says which on stderr;
 * each webhook is sent once to every connected destination (README, "What
 * works today"). `dh send` posts to the selected environment's ingest
 * address, which the API it talks to says: nothing about ingest is given
 * to `dh` (`dh send --help`; docs/definition.md, "Worker addresses"), and
 * `dh routing` prints that address whole. Each environment has its own
 * webhook data and its own ingest address (`dh environments --help`;
 * docs/definition.md, "Ingest address"). Ingest is the public endpoint
 * (docs/definition.md, "Ingest Worker"): it needs no credential, and an
 * address that names no environment is refused with 404 and stores
 * nothing.
 *
 * Proven a layer down: a destination that is not a public address refused
 * at apply, at connect and at send on a stack that sends only to public
 * addresses (`test/integration/destinations.test.ts`); this stack sends to
 * Acme on `localhost`, so it allows any.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String }),
  attempts: Schema.Array(Schema.Unknown),
});

const configFile = (destinations: Record<string, string>, source: string) =>
  `export default ${JSON.stringify({
    destinations: Object.fromEntries(
      Object.entries(destinations).map(([name, url]) => [name, { url }]),
    ),
    connections: Object.keys(destinations).map((destination) => ({
      source,
      destination,
    })),
  })};\n`;

journey(
  "an owner applies routing in their hosted environment, a provider's webhook reaches their app once, and so does one from dh send, at the address the API gives",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { environment, ingest, cli } = yield* owner;
    // Its own environment, selected as login would have: plain commands.
    const production = yield* environment("hosted");
    const dh = yield* cli({ environment: production });
    const receiver = yield* Names.receiver("app");
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({ app: acme.hook(receiver) }, "stripe"),
    );
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    expect(applied.stderr).toContain(`→ ${production.name} (${production.id})`);

    const emitted = yield* acme.emitStripe({
      to: `${ingest(production)}/stripe`,
    });
    const accepted = yield* Accepted.of(emitted);
    expect(accepted.deliveries).toHaveLength(1);
    const arrived = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(arrived.count).toBe(1);
    expect(arrived.requests[0]?.bodyBase64).toBe(emitted.sent.bodyBase64);
    expect(arrived.requests[0]?.headers["stripe-signature"]).toBe(
      emitted.sent.headers["stripe-signature"] ?? "",
    );

    const settled = yield* eventually(
      Effect.flatMap(
        dh.json(
          DeliveryDetail,
          "deliveries",
          "get",
          accepted.deliveries[0] ?? "",
        ),
        (found) =>
          holds("settled", found, (d) => d.delivery.status !== "pending"),
      ),
      { what: "the delivery to be settled", within: "30 seconds" },
    );
    expect(settled.delivery.status).toBe("delivered");
    expect(settled.attempts).toHaveLength(1);
    expect((yield* acme.received(receiver)).count).toBe(1);

    // `dh routing` gives the whole address, and `dh send` posts there,
    // told nothing of ingest.
    const address = ingest(production);
    expect((yield* dh.run("routing")).stdout).toContain(`${address}/stripe`);
    const sent = yield* dh.run("send", "stripe", "--json");
    expect(sent.code).toBe(0);
    expect(sent.stderr).toBe(`→ ${address}/stripe\n`);
    const answer = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Accepted.Accepted),
    )(sent.stdout);
    expect(answer.deliveries).toHaveLength(1);
    const both = yield* acme.received(receiver, { wait: 2, timeout: 30_000 });
    expect(both.count).toBe(2);
    expect(both.requests[1]?.headers["x-durablehooks-request-id"]).toBe(
      answer.id,
    );
  }),
);

journey(
  "a second environment of the workspace, staging, has its own address and its own data; an address that names no environment is refused with 404 and stores nothing",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const hosted = yield* HostedStack;
    const { environment, ingest, cli } = yield* owner;
    const production = yield* environment("main");
    const dh = yield* cli({ environment: production });
    const staging = yield* dh.json(
      Owner.Environment,
      "environments",
      "create",
      `staging-${yield* Names.word(4)}`,
    );
    expect(staging.workspaceId).toBe(production.workspaceId);
    expect(staging.slug).not.toBe(production.slug);
    const before = yield* dh.json(Page, "requests", "list");
    expect(before.items).toEqual([]);

    const receiver = yield* Names.receiver("staging");
    yield* dh.write(
      "staging.config.ts",
      configFile({ app: acme.hook(receiver) }, "github"),
    );
    expect(
      (yield* dh.run(
        "-e",
        staging.id,
        "apply",
        "--config",
        "staging.config.ts",
      )).code,
    ).toBe(0);
    const emitted = yield* acme.emitGithub({ to: `${ingest(staging)}/github` });
    expect(emitted.answers).toMatchObject([{ status: 200 }]);
    expect(
      (yield* acme.received(receiver, { wait: 1, timeout: 30_000 })).count,
    ).toBe(1);

    const inStaging = yield* dh.json(
      Page,
      "-e",
      staging.id,
      "requests",
      "list",
    );
    expect(inStaging.items).toHaveLength(1);
    expect(yield* dh.json(Page, "requests", "list")).toEqual(before);
    // Each keeps its own routing.
    const stagingRouting = yield* dh.run("-e", staging.id, "routing");
    expect(stagingRouting.stdout).toContain("/github");
    expect(stagingRouting.stdout).not.toContain("/stripe");

    // Ingest took those with no credential at all; an address that names
    // no environment takes nothing, and an identifier is not an address.
    const unknown = yield* acme.emit({
      to: `${hosted.ingestUrl}/in/${"z".repeat(12)}/stripe`,
      json: { guess: true },
    });
    expect(unknown.answers).toMatchObject([
      { status: 404, body: '{"error":"No environment has this address"}' },
    ]);
    const byId = yield* acme.emit({
      to: `${hosted.ingestUrl}/in/${production.id}/stripe`,
      json: { guess: true },
    });
    expect(byId.answers).toMatchObject([{ status: 404 }]);
    expect(yield* dh.json(Page, "requests", "list")).toEqual(before);
    expect(
      (yield* dh.json(Page, "-e", staging.id, "requests", "list")).items,
    ).toHaveLength(1);
  }),
);
