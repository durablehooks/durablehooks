/**
 * An owner moves between environments and stacks with `dh use`, `--local`,
 * `dh whoami` and `dh logout`.
 *
 * The documented promise (README, "Against a deployed stack";
 * docs/definition.md, "CLI target"):
 * - `dh use` chooses the environment plain commands act on, by identifier,
 *   slug or name (`dh use --help`); a name two environments share is not
 *   guessed.
 * - `--local` goes to the local stack for one command; `dh use local` until
 *   `dh use <environment>`, which goes back without the address being given
 *   again.
 * - `dh whoami` says who the API takes you for, and which API and
 *   environment commands go to (`dh whoami --help`).
 * - `dh logout` ends the session on the API (docs/definition.md, "A CLI
 *   session can do whatever its person can"), and commands go back to the
 *   local stack.
 * - Each command that changes something says which environment it acted
 *   on, on stderr.
 *
 * The hosted CLI prints where to send webhooks as a path, `/in/<slug>`,
 * because the API does not say where ingest is served (`dh`'s own source
 * says so). A person needs the whole address; that is an expected failure.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const WhoAmI = Schema.Struct({
  _tag: Schema.String,
  apiUrl: Schema.String,
  environmentId: Schema.NullOr(Schema.String),
});

journey(
  "dh use selects an environment by its name, its slug or its identifier, and dh whoami says so",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, email, production, cli } = yield* owner;
    const dh = yield* cli();
    const chosen = yield* environment("chosen");
    for (const word of [chosen.name, chosen.slug, chosen.id]) {
      expect((yield* dh.run("use", "production")).code).toBe(0);
      const used = yield* dh.run("use", word);
      expect({ word, code: used.code }).toEqual({ word, code: 0 });
      expect(used.stdout).toContain(
        `Commands now act on ${chosen.name}, at ${hosted.apiUrl}.`,
      );
      const who = yield* dh.json(WhoAmI, "whoami");
      expect(who).toEqual({
        _tag: "SignedInUser",
        apiUrl: hosted.apiUrl,
        environmentId: chosen.id,
      });
    }
    const said = yield* dh.run("whoami");
    expect(said.stdout).toContain(`Signed in as ${email}`);
    expect(said.stdout).toContain(`API          ${hosted.apiUrl}`);
    expect(said.stdout).toContain(`environment  ${chosen.name} (${chosen.id})`);
    expect((yield* dh.run("use", production.id)).code).toBe(0);
  }),
);

journey(
  "a name two environments share is not guessed: dh use lists both",
  Effect.gen(function* () {
    const { cli } = yield* owner;
    const dh = yield* cli();
    const twins = [
      yield* dh.json(Owner.Environment, "environments", "create", "twin"),
      yield* dh.json(Owner.Environment, "environments", "create", "twin"),
    ];
    const before = yield* dh.json(WhoAmI, "whoami");
    const used = yield* dh.run("use", "twin");
    expect(used.code).toBe(1);
    expect(used.stderr).toContain(
      "Several environments are called twin. Name one by its identifier:",
    );
    for (const twin of twins) {
      expect(used.stderr).toContain(twin.id);
    }
    expect((yield* dh.json(WhoAmI, "whoami")).environmentId).toBe(
      before.environmentId,
    );
  }),
);

journey(
  "--local goes to the local stack for one command, and dh use local and back needs no address",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const open = yield* OpenStack;
    const { production, cli } = yield* owner;
    const dh = yield* cli();

    const once = yield* dh.json(WhoAmI, "--local", "whoami");
    expect(once).toMatchObject({ _tag: "Anyone", apiUrl: open.apiUrl });
    expect((yield* dh.json(WhoAmI, "whoami")).apiUrl).toBe(hosted.apiUrl);

    const toLocal = yield* dh.run("use", "local");
    expect(toLocal.code).toBe(0);
    expect(toLocal.stdout).toContain(
      `Commands now go to the local stack, at ${open.apiUrl}.`,
    );
    expect(toLocal.stdout).toContain(
      `Your session for ${hosted.apiUrl} is kept`,
    );
    expect(yield* dh.json(WhoAmI, "whoami")).toMatchObject({
      _tag: "Anyone",
      apiUrl: open.apiUrl,
    });

    const back = yield* dh.run("use", "production");
    expect(back.code).toBe(0);
    expect(yield* dh.json(WhoAmI, "whoami")).toMatchObject({
      _tag: "SignedInUser",
      apiUrl: hosted.apiUrl,
      environmentId: production.id,
    });
  }),
);

journey(
  "a command that changes something names the environment and API it acted on, on stderr",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("changed");
    const where = `In ${place.name} (${place.id}), at ${hosted.apiUrl}.\n`;
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: "https://app.example.com/hooks/app" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const applied = yield* dh.run("-e", place.id, "apply");
    expect(applied.stderr).toBe(where);
    const created = yield* dh.run(
      "-e",
      place.id,
      "keys",
      "create",
      "named",
      "--json",
    );
    expect(created.stderr).toBe(where);
    const keyId = (JSON.parse(created.stdout) as { key: { id: string } }).key
      .id;
    const revoked = yield* dh.run("-e", place.id, "keys", "revoke", keyId);
    expect(revoked.stderr).toBe(where);
    // Reading changes nothing, and says nothing on stderr.
    expect((yield* dh.run("-e", place.id, "routing")).stderr).toBe("");
  }),
);

journey(
  "dh logout ends the session on the server, and later commands say to sign in",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const open = yield* OpenStack;
    // A session of its own: this one is ended.
    const { newSession, cli } = yield* owner;
    const token = yield* newSession;
    const leaving = { dh: yield* cli({ token }) };
    expect(
      (yield* Http.send("GET", `${hosted.apiUrl}/v1/whoami`, { token })).status,
    ).toBe(200);

    const out = yield* leaving.dh.run("logout");
    expect(out.code).toBe(0);
    expect(out.stdout).toContain(`Signed out of ${hosted.apiUrl}.`);
    expect(out.stdout).toContain(
      `Commands now go to the local stack, at ${open.apiUrl}.`,
    );
    const stale = yield* Http.send("GET", `${hosted.apiUrl}/v1/whoami`, {
      token,
    });
    expect(stale.status).toBe(401);

    expect((yield* leaving.dh.json(WhoAmI, "whoami")).apiUrl).toBe(open.apiUrl);
    const back = yield* leaving.dh.run("use", "production");
    expect(back.code).toBe(1);
    // The address is forgotten with the session: it has to be given again.
    expect(back.stderr).toContain(
      "Which API? Give its address once, as --api-url",
    );
    const named = yield* leaving.dh.run("--api-url", hosted.apiUrl, "whoami");
    expect(named.code).toBe(1);
    expect(named.stderr).toContain("Sign in with `dh login`");
  }),
);

journey(
  "the hosted CLI prints the whole ingest address, host included",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("address");
    const address = `${hosted.ingestUrl}/in/${place.slug}`;
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: "https://app.example.com/hooks/app" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const applied = yield* dh.run("-e", place.id, "apply");
    expect(applied.stdout).toContain(`${address}/stripe`);
    const used = yield* dh.run("use", place.id);
    expect(used.stdout).toContain(`${address}/<source>`);
    expect((yield* dh.run("use", "production")).code).toBe(0);
  }),
  {
    failing:
      "it prints `/in/<slug>/stripe` and `send to /in/<slug>/<source>` with no host: the API does not say where ingest is served",
  },
);
