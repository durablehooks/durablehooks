/**
 * An owner tries their hosted environment out with `dh send`.
 *
 * The documented promises (`dh send --help`, `dh --help`): `dh send` posts
 * to the selected environment's ingest address. The API does not say where
 * its ingest is served, so for a hosted API `dh` is told, with
 * `--ingest-url` or `DURABLEHOOKS_INGEST_URL`, and says so when it is not.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import { journey } from "../../support/Journey.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Accepted = Schema.Struct({
  id: Schema.String,
  deliveries: Schema.Array(Schema.String),
});

journey(
  "dh send posts to the hosted environment's address when told where ingest is",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { environment, ingest, cli } = yield* owner;
    const production = yield* environment("send");
    const address = ingest(production);
    const ingestUrl = new URL(address).origin;
    const receiver = yield* Names.receiver("app");

    // Without being told, it says what to give.
    const untold = yield* cli({ environment: production });
    const refused = yield* untold.run("send", "stripe");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("--ingest-url");
    expect(refused.stderr).toContain("DURABLEHOOKS_INGEST_URL");

    const dh = yield* cli({
      environment: production,
      env: { DURABLEHOOKS_INGEST_URL: ingestUrl },
    });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    // Told where ingest is, `dh routing` gives the whole address too.
    expect((yield* dh.run("routing")).stdout).toContain(`${address}/stripe`);

    const sent = yield* dh.run("send", "stripe", "--json");
    expect(sent.code).toBe(0);
    expect(sent.stderr).toBe(`Sent to ${address}/stripe.\n`);
    const answer = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Accepted),
    )(sent.stdout);
    expect(answer.deliveries).toHaveLength(1);

    const arrived = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(arrived.count).toBe(1);
    expect(arrived.requests[0]?.headers["x-durablehooks-request-id"]).toBe(
      answer.id,
    );
  }),
);
