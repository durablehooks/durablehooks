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
import { journey } from "../../support/Journey.ts";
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
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

journey(
  "a key is shown once and never listed; a program holding it acts in its environment, is refused in any other as if it did not exist, cannot manage anything, and is refused with 401 once revoked",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli, ingest, production, workspace } = yield* owner;
    const dh = yield* cli();
    const place = yield* environment("keys");

    // 1. Created: the secret shown once, and never by a list.
    const created = yield* dh.run("-e", place.id, "keys", "create", "ci");
    expect(created.code).toBe(0);
    const secret = /^\s+(dh_\S+)$/m.exec(created.stdout)?.[1] ?? "";
    expect(secret).toMatch(/^dh_/);
    expect(created.stdout).toContain("Copy it now: it is not shown again.");
    expect(created.stderr).toBe(
      `→ ${place.name} (${place.id}) at ${hosted.apiUrl}\n`,
    );
    const listed = yield* dh.run("-e", place.id, "keys", "list");
    const listedJson = yield* dh.run("-e", place.id, "keys", "list", "--json");
    for (const output of [listed, listedJson]) {
      expect(output.code).toBe(0);
      expect(output.stdout).toContain("ci");
      expect(output.stdout).not.toContain(secret);
    }
    const [key] = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Array(Key)),
    )(listedJson.stdout);
    expect(secret.startsWith(key?.hint ?? "-")).toBe(true);
    expect(key?.hint.length ?? 0).toBeLessThan(secret.length / 2);
    const keyId = key?.id ?? "";

    // 2. A program on another machine: no session, only the API's address
    // and the key. It acts in the key's environment.
    const program = yield* Dh.make({
      local: yield* OpenStack,
      env: {
        DURABLEHOOKS_API_URL: hosted.apiUrl,
        DURABLEHOOKS_API_KEY: secret,
      },
    });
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
      principal: { _tag: "KeyHolder", keyId, environmentId: place.id },
      apiUrl: hosted.apiUrl,
      environmentId: place.id,
    });
    expect((yield* program.json(Page, "requests", "list")).items).toHaveLength(
      1,
    );
    expect((yield* program.run("routing")).code).toBe(0);

    // 3. Refused in another environment of the same owner, exactly as in
    // one that does not exist, by dh and by the API.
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
        { token: secret },
      );
      expect(answer.status).toBe(403);
    }

    // 4. It cannot manage anything: keys, workspaces and environments are
    // for people, and nothing was made.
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
    const keys = yield* dh.json(
      Schema.Array(Key),
      "-e",
      place.id,
      "keys",
      "list",
    );
    expect(keys.map((each) => each.name)).toEqual(["ci"]);
    const workspaces = yield* dh.json(
      Schema.Array(Schema.Unknown),
      "workspaces",
      "list",
    );
    expect(workspaces).toHaveLength(1);

    // 5. Revoked: refused at once, with 401, as an unknown key is.
    const revoked = yield* dh.run("-e", place.id, "keys", "revoke", keyId);
    expect(revoked.code).toBe(0);
    expect(revoked.stdout).toContain(`Revoked ci (${keyId})`);
    expect(revoked.stderr).toBe(
      `→ ${place.name} (${place.id}) at ${hosted.apiUrl}\n`,
    );
    const afterwards = yield* program.run("requests", "list");
    expect(afterwards.code).toBe(1);
    expect(afterwards.stderr).toContain(
      "Invalid API key. Use another, or sign in.",
    );
    const answer = yield* Http.send(
      "GET",
      `${hosted.apiUrl}/v1/environments/${place.id}/requests`,
      { token: secret },
    );
    expect(answer.status).toBe(401);
    const [gone] = yield* dh.json(
      Schema.Array(Key),
      "-e",
      place.id,
      "keys",
      "list",
    );
    expect(gone?.revokedAt).not.toBeNull();
  }),
  { timeout: 120_000 },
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
    // A program told nothing else goes to the hosted service.
    const program = yield* Dh.make({
      local: yield* OpenStack,
      hosted,
      env: exports,
    });
    const who = yield* program.run("whoami", "--json");
    expect(who.stdout).toContain(`"apiUrl": "${hosted.apiUrl}"`);
  }),
);
