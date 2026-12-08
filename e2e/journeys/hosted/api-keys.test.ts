/**
 * An owner gives a program an API key, and the program uses it.
 *
 * The documented promise: `dh keys create` prints the key's secret, once
 * (README, "Against a deployed stack"; `dh keys create --help`: "Its secret
 * is shown once"). A key works in one environment (docs/definition.md,
 * "API keys"), so it is refused anywhere else, and it cannot manage
 * anything: keys, workspaces and environments are for people (`dh`'s own
 * refusal: "An API key cannot do this. Sign in instead."). A revoked key is
 * refused "at once and for good" (`dh keys revoke --help`), with 401, as an
 * unknown key is (docs/definition.md, milestone 3a).
 *
 * README: "A program needs only a key: with `DURABLEHOOKS_API_KEY` set,
 * every command acts in that key's environment." What `dh keys create`
 * tells a person to export is tried as it is printed.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
import { gap, journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Key = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  name: Schema.String,
  hint: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
});
const Issued = Schema.Struct({ key: Key, secret: Schema.String });

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

/** An environment of its own, a key for it, and a program holding the key. */
const setUp = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const { environment, cli } = yield* owner;
  const dh = yield* cli();
  const place = yield* environment("keys");
  const issued = yield* dh.json(Issued, "-e", place.id, "keys", "create", "ci");
  // A program on another machine: no session, only what it is given.
  const program = yield* Dh.make({
    local: yield* OpenStack,
    env: {
      DURABLEHOOKS_API_URL: hosted.apiUrl,
      DURABLEHOOKS_API_KEY: issued.secret,
    },
  });
  return { hosted, place, issued, program };
});

journey(
  "dh keys create shows the secret once, and dh keys list never does",
  Effect.gen(function* () {
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("keys");
    const created = yield* dh.run(
      "-e",
      place.id,
      "keys",
      "create",
      "deploy-bot",
    );
    expect(created.code).toBe(0);
    const secret = /^\s+(dh_\S+)$/m.exec(created.stdout)?.[1] ?? "";
    expect(secret).toMatch(/^dh_/);
    expect(created.stdout).toContain("Copy it now: it is not shown again.");
    expect(created.stderr).toContain(`→ ${place.name} (${place.id})`);

    const listed = yield* dh.run("-e", place.id, "keys", "list");
    const listedJson = yield* dh.run("-e", place.id, "keys", "list", "--json");
    for (const output of [listed, listedJson]) {
      expect(output.code).toBe(0);
      expect(output.stdout).toContain("deploy-bot");
      expect(output.stdout).not.toContain(secret);
    }
    const [key] = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Array(Key)),
    )(listedJson.stdout);
    expect(secret.startsWith(key?.hint ?? "-")).toBe(true);
    expect(key?.hint.length ?? 0).toBeLessThan(secret.length / 2);
  }),
);

journey(
  "with only the API's address and a key, a program acts in the key's environment",
  Effect.gen(function* () {
    const { hosted, place, issued, program } = yield* setUp;
    const { ingest } = yield* owner;
    const sent = yield* (yield* Acme).emit({
      to: `${ingest(place)}/stripe`,
      json: { for: "the program" },
    });
    expect(sent.answers).toMatchObject([{ status: 200 }]);

    // `dh whoami --json`: the API's principal, and where commands go.
    const who = yield* program.json(
      Schema.Struct({
        principal: Schema.Struct({
          _tag: Schema.String,
          keyId: Schema.String,
          environmentId: Schema.String,
        }),
        apiUrl: Schema.String,
        environmentId: Schema.String,
      }),
      "whoami",
    );
    expect(who).toEqual({
      principal: {
        _tag: "KeyHolder",
        keyId: issued.key.id,
        environmentId: place.id,
      },
      apiUrl: hosted.apiUrl,
      environmentId: place.id,
    });
    const page = yield* program.json(Page, "requests", "list");
    expect(page.items).toHaveLength(1);
    const applied = yield* program.run("routing");
    expect(applied.code).toBe(0);
  }),
);

journey(
  "the exports dh keys create prints are enough for a program to reach the hosted API",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("keys");
    const created = yield* dh.run("-e", place.id, "keys", "create", "printed");
    const exports = Object.fromEntries(
      [...created.stdout.matchAll(/^\s+export (\w+)=(\S+)$/gm)].map(
        ([, name = "", value = ""]) => [name, value],
      ),
    );
    expect(Object.keys(exports)).toContain("DURABLEHOOKS_API_KEY");
    const program = yield* Dh.make({ local: yield* OpenStack, env: exports });
    const who = yield* program.run("whoami", "--json");
    yield* gap(() =>
      expect(who.stdout).toContain(`"apiUrl": "${hosted.apiUrl}"`),
    );
  }),
  {
    failing:
      "it prints DURABLEHOOKS_API_KEY and DURABLEHOOKS_ENVIRONMENT but no API address, so the program talks to the local stack instead",
  },
);

journey(
  "a key is refused in another environment of the same owner, as if that environment did not exist",
  Effect.gen(function* () {
    const { hosted, issued, program } = yield* setUp;
    const { production } = yield* owner;
    const elsewhere = yield* program.run(
      "-e",
      production.id,
      "requests",
      "list",
    );
    expect(elsewhere.code).toBe(1);
    expect(elsewhere.stdout).toBe("");
    expect(elsewhere.stderr).toContain(
      "You do not have access to this environment.",
    );
    const nowhere = yield* program.run(
      "-e",
      "env_01M8F9MCJBW473FFFN7ETJA5S0",
      "requests",
      "list",
    );
    expect(nowhere.stderr).toBe(elsewhere.stderr);

    for (const environmentId of [
      production.id,
      "env_01M8F9MCJBW473FFFN7ETJA5S0",
    ]) {
      const answer = yield* Http.send(
        "GET",
        `${hosted.apiUrl}/v1/environments/${environmentId}/requests`,
        { token: issued.secret },
      );
      expect(answer.status).toBe(403);
    }
  }),
);

journey(
  "a key cannot create keys, workspaces or environments",
  Effect.gen(function* () {
    const { place, program } = yield* setUp;
    const { workspace } = yield* owner;
    for (const command of [
      ["keys", "create", "another"],
      ["keys", "list"],
      ["workspaces", "create", "Mine now"],
      ["environments", "create", "mine-now", "-w", workspace.id],
    ]) {
      const refused = yield* program.run("-e", place.id, ...command);
      expect({ command, code: refused.code }).toEqual({ command, code: 1 });
      expect(refused.stderr).toContain(
        "An API key cannot do this. Sign in instead.",
      );
    }
    const { cli } = yield* owner;
    const dh = yield* cli();
    const keys = yield* dh.json(
      Schema.Array(Key),
      "-e",
      place.id,
      "keys",
      "list",
    );
    expect(keys.map((key) => key.name)).toEqual(["ci"]);
    const workspaces = yield* dh.json(
      Schema.Array(Schema.Unknown),
      "workspaces",
      "list",
    );
    expect(workspaces).toHaveLength(1);
  }),
);

journey(
  "after dh keys revoke, the key answers 401",
  Effect.gen(function* () {
    const { hosted, place, issued, program } = yield* setUp;
    const { cli } = yield* owner;
    const dh = yield* cli();
    expect((yield* program.run("requests", "list")).code).toBe(0);

    const revoked = yield* dh.run(
      "-e",
      place.id,
      "keys",
      "revoke",
      issued.key.id,
    );
    expect(revoked.code).toBe(0);
    expect(revoked.stdout).toContain(`Revoked ci (${issued.key.id})`);

    const refused = yield* program.run("requests", "list");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      "Invalid API key. Use another, or sign in.",
    );
    const answer = yield* Http.send(
      "GET",
      `${hosted.apiUrl}/v1/environments/${place.id}/requests`,
      { token: issued.secret },
    );
    expect(answer.status).toBe(401);
    const [listed] = yield* dh.json(
      Schema.Array(Key),
      "-e",
      place.id,
      "keys",
      "list",
    );
    expect(listed?.revokedAt).not.toBeNull();
  }),
);
