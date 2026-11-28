/**
 * An owner routes a hosted environment to their app, and a provider's
 * webhook reaches it. A second environment of the same workspace is kept
 * apart.
 *
 * The documented promise: `dh apply` acts on the environment login
 * selected (README, "Against a deployed stack"); each webhook is sent once
 * to every connected destination (README, "What works today"). Each
 * environment has its own webhook data and its own ingest address
 * (`dh environments --help`; docs/definition.md, "Ingest address").
 *
 * "A deployed stack sends only to public addresses. `dh apply` refuses
 * routing with a destination on a loopback, private, link-local or other
 * reserved address, or at a name such as `localhost` or one under `.local`
 * or `.internal`; it names each refused destination and why, and changes
 * nothing" (README, "Against a deployed stack"). This stack is started the
 * way CONTRIBUTING.md runs one "the way it is deployed", with Acme's one
 * host and port excepted, so its journeys can deliver to Acme; every other
 * private address, the same host on another port included, is refused.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);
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
  "an owner applies routing in their hosted environment, and a provider's webhook reaches their app once",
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
    expect(applied.stderr).toContain(
      `In ${production.name} (${production.id})`,
    );

    const emitted = yield* acme.emitStripe({
      to: `${ingest(production)}/stripe`,
    });
    const [answer] = emitted.answers;
    const accepted = yield* Schema.decodeUnknownEffect(Accepted)(
      answer !== undefined && "body" in answer ? answer.body : "",
    );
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
  }),
);

journey(
  "a second environment of the workspace, staging, has its own address and its own data",
  Effect.gen(function* () {
    const acme = yield* Acme;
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
  }),
);

journey(
  "a hosted environment refuses a destination on a private or link-local address",
  Effect.gen(function* () {
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("private");
    const before = yield* dh.run("-e", place.id, "routing");
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/hooks/app",
      // Loopback, though not on the port excepted for Acme.
      "http://localhost:1/hooks/app",
      "http://[::1]/hooks",
      // 127.0.0.1, written as one number.
      "http://2130706433/hooks",
      "http://192.168.1.10/hooks",
    ]) {
      yield* dh.write(
        "private.config.ts",
        configFile({ inside: url }, "stripe"),
      );
      const refused = yield* dh.run(
        "-e",
        place.id,
        "apply",
        "--config",
        "private.config.ts",
      );
      // It names each refused destination, by name and URL.
      expect({ url, code: refused.code }).toEqual({ url, code: 1 });
      expect(refused.stderr).toContain(`inside: refused to send to ${url}`);
    }

    // Nothing changed.
    const after = yield* dh.run("-e", place.id, "routing");
    expect(after.code).toBe(0);
    expect(after.stdout).toBe(before.stdout);
    expect(after.stdout).not.toContain("inside");
  }),
);
