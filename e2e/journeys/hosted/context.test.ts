/**
 * An owner moves between environments and stacks with `dh use`, `--local`,
 * `dh whoami`, `dh login` and `dh logout`.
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
 * - Each command that changes something says which environment it acted
 *   on, on stderr.
 * - Where to send webhooks is printed whole, host and all: the API says
 *   where its ingest is served (docs/definition.md, "Worker addresses").
 * - `dh login` when already signed in signs in again, and keeps the
 *   environment chosen.
 * - `dh logout` ends the session on the API (docs/definition.md, "A CLI
 *   session can do whatever its person can"), and commands go back to the
 *   hosted service, signed out.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** `dh whoami --json`: the API's principal, and where commands go. */
const WhoAmI = Schema.Struct({
  principal: Schema.Struct({ _tag: Schema.String }),
  apiUrl: Schema.String,
  environmentId: Schema.NullOr(Schema.String),
});

journey(
  "dh use selects an environment by its name, its slug or its identifier and never guesses a shared name; --local and dh use local go to the local stack and back; a change says where on stderr, with the whole ingest address; dh login again keeps the environment",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const open = yield* OpenStack;
    const { environment, email, production, cli } = yield* owner;
    const dh = yield* cli();

    // 1. By name, slug or identifier, and whoami says so.
    const chosen = yield* environment("chosen");
    for (const word of [chosen.name, chosen.slug, chosen.id]) {
      expect((yield* dh.run("use", "production")).code).toBe(0);
      const used = yield* dh.run("use", word);
      expect({ word, code: used.code }).toEqual({ word, code: 0 });
      expect(used.stdout).toContain(
        `Using ${chosen.name} (${chosen.id}) at ${hosted.apiUrl}`,
      );
      const who = yield* dh.json(WhoAmI, "whoami");
      expect(who).toEqual({
        principal: { _tag: "SignedInUser" },
        apiUrl: hosted.apiUrl,
        environmentId: chosen.id,
      });
    }
    const said = yield* dh.run("whoami");
    expect(said.stdout).toContain(`Logged in as ${email}`);
    expect(said.stdout).toContain(`api          ${hosted.apiUrl}`);
    expect(said.stdout).toContain(`environment  ${chosen.name} (${chosen.id})`);

    // 2. A name two environments share is not guessed: both are listed,
    // and the environment in use stays.
    const twins = [
      yield* dh.json(Owner.Environment, "environments", "create", "twin"),
      yield* dh.json(Owner.Environment, "environments", "create", "twin"),
    ];
    const twin = yield* dh.run("use", "twin");
    expect(twin.code).toBe(1);
    expect(twin.stderr).toContain(
      "Several environments are called twin. Pick one by ID:",
    );
    for (const each of twins) {
      expect(twin.stderr).toContain(each.id);
    }
    expect((yield* dh.json(WhoAmI, "whoami")).environmentId).toBe(chosen.id);

    // 3. --local for one command; dh use local until dh use <environment>.
    const once = yield* dh.json(WhoAmI, "--local", "whoami");
    expect(once).toMatchObject({
      principal: { _tag: "Anyone" },
      apiUrl: open.apiUrl,
    });
    expect((yield* dh.json(WhoAmI, "whoami")).apiUrl).toBe(hosted.apiUrl);
    const toLocal = yield* dh.run("use", "local");
    expect(toLocal.code).toBe(0);
    expect(toLocal.stdout).toContain(`Using the local stack (${open.apiUrl})`);
    expect(toLocal.stdout).toContain(`Session kept for ${hosted.apiUrl}`);
    expect(yield* dh.json(WhoAmI, "whoami")).toMatchObject({
      principal: { _tag: "Anyone" },
      apiUrl: open.apiUrl,
    });
    const back = yield* dh.run("use", "production");
    expect(back.code).toBe(0);
    expect(yield* dh.json(WhoAmI, "whoami")).toMatchObject({
      principal: { _tag: "SignedInUser" },
      apiUrl: hosted.apiUrl,
      environmentId: production.id,
    });

    // 4. A change names the environment and API it acted on, on stderr;
    // a read says nothing there. Where to send is the whole address.
    const where = `→ ${chosen.name} (${chosen.id}) at ${hosted.apiUrl}\n`;
    const address = `${hosted.ingestUrl}/in/${chosen.slug}`;
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: "http://localhost:9/hooks/app" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const applied = yield* dh.run("-e", chosen.id, "apply");
    expect(applied.stderr).toBe(where);
    expect(applied.stdout).toContain(`${address}/stripe`);
    const created = yield* dh.run(
      "-e",
      chosen.id,
      "keys",
      "create",
      "named",
      "--json",
    );
    expect(created.stderr).toBe(where);
    const keyId = (JSON.parse(created.stdout) as { key: { id: string } }).key
      .id;
    const revoked = yield* dh.run("-e", chosen.id, "keys", "revoke", keyId);
    expect(revoked.stderr).toBe(where);
    expect((yield* dh.run("-e", chosen.id, "routing")).stderr).toBe("");
    const usedChosen = yield* dh.run("use", chosen.id);
    expect(usedChosen.stdout).toContain(`${address}/<source>`);

    // 5. Signing in again, already signed in: a new session, and the
    // environment chosen kept.
    const temporary = yield* dh.run("init", "receive");
    expect(temporary.code).toBe(0);
    const post = (body: string) =>
      Effect.promise(() =>
        fetch(temporary.stdout.trim(), { method: "POST", body }),
      );
    expect((yield* post("private sample")).status).toBe(200);
    expect((yield* dh.run("inbox", "--keep")).code).toBe(1);
    const before = yield* Owner.storedToken(dh, hosted.apiUrl);
    const login = yield* dh.start(
      "--api-url",
      hosted.apiUrl,
      "login",
      "--no-browser",
    );
    const [, userCode = ""] = yield* login.line(
      /\/device\?user_code=([A-Z0-9]+)/,
      "30 seconds",
    );
    const browser = yield* Browser.make(hosted.apiUrl);
    expect(
      (yield* browser.signIn({ email, password: Owner.password })).status,
    ).toBe(200);
    yield* browser.claim(userCode);
    expect((yield* browser.approve(userCode)).status).toBe(200);
    expect(yield* login.finished).toBe(0);
    expect(yield* login.outputOf("stdout")).toContain(
      `Logged in to ${hosted.apiUrl} as ${email}`,
    );
    const after = yield* Owner.storedToken(dh, hosted.apiUrl);
    expect(after._tag).toBe("Some");
    expect(after).not.toEqual(before);

    // The private reader survives login. Only future traffic enters Activity.
    const kept = yield* dh.run("inbox", "--keep", "-e", chosen.id);
    expect(kept.code, kept.stderr).toBe(0);
    expect(kept.stdout).not.toContain("private sample");
    expect((yield* post("future traffic")).status).toBe(200);
    const history = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(Schema.Struct({ path: Schema.String })),
      }),
      "requests",
      "list",
      "-e",
      chosen.id,
    );
    expect(history.items.map((row) => row.path)).toEqual([
      "/inbox-" +
        temporary.stdout.trim().split("/").at(-1)?.slice(0, 16).toLowerCase(),
    ]);
    expect((yield* dh.run("inbox", "--guest")).code).toBe(1);
    expect((yield* dh.run("inbox", "--keep", "-e", production.id)).code).toBe(
      1,
    );

    expect((yield* dh.json(WhoAmI, "whoami")).environmentId).toBe(chosen.id);
  }),
  { timeout: 120_000 },
);

journey(
  "dh logout ends the session on the server, and later commands say to sign in",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    // A session of its own: this one is ended.
    const { newSession, cli } = yield* owner;
    const token = yield* newSession;
    const leaving = { dh: yield* cli({ token }) };
    expect(
      (yield* Http.send("GET", `${hosted.apiUrl}/v1/whoami`, { token })).status,
    ).toBe(200);

    const out = yield* leaving.dh.run("logout");
    expect(out.code).toBe(0);
    expect(out.stdout).toBe(`Logged out of ${hosted.apiUrl}\n`);
    const stale = yield* Http.send("GET", `${hosted.apiUrl}/v1/whoami`, {
      token,
    });
    expect(stale.status).toBe(401);

    // Commands go to the hosted service, which this dh was given, signed out.
    const back = yield* leaving.dh.run("use", "production");
    expect(back.code).toBe(1);
    expect(back.stderr).toContain(
      `Not logged in to ${hosted.apiUrl}. Log in: dh login`,
    );
    const named = yield* leaving.dh.run("--api-url", hosted.apiUrl, "whoami");
    expect(named.code).toBe(1);
    expect(named.stderr).toContain("Log in (dh login)");
  }),
);

// The CLI can prepare an isolated hosted environment, then use the same
// saved filters, workspace and usage APIs as the dashboard.
journey(
  "an owner opens a development environment without switching and manages a saved view from dh",
  Effect.gen(function* () {
    const { cli, production, workspace } = yield* Owner.once();
    const dh = yield* cli();
    const personal = yield* dh.json(
      Schema.Struct({ id: Schema.String }),
      "environments",
      "local",
      "--workspace",
      workspace.id,
    );
    expect(personal.id).not.toBe(production.id);
    const id = yield* dh.run(
      "environments",
      "local",
      "--id",
      "--workspace",
      workspace.id,
    );
    expect(id.stdout.trim()).toBe(personal.id);
    const unattended = yield* dh.run(
      "billing",
      "change",
      "pro",
      "--workspace",
      workspace.id,
    );
    expect(unattended.code).toBe(1);
    expect(unattended.stderr).toContain("interactive terminal");
    expect((yield* dh.json(WhoAmI, "whoami")).environmentId).toBe(
      production.id,
    );
    for (const args of [["invitations", "list"], ["usage"]]) {
      const result = yield* dh.run(
        ...args,
        "--workspace",
        workspace.id,
        "--json",
      );
      expect(result.code, result.stderr).toBe(0);
    }
    const view = yield* dh.json(
      Schema.Struct({ id: Schema.String }),
      "views",
      "create",
      "deliveries",
      "Failures",
      "--search",
      "status=failed",
      "-e",
      personal.id,
    );
    const renamed = yield* dh.run(
      "views",
      "update",
      view.id,
      "--name",
      "Review",
      "-e",
      personal.id,
    );
    expect(renamed.code, renamed.stderr).toBe(0);
    expect(
      (yield* dh.run("views", "list", "-e", personal.id, "--json")).stdout,
    ).toContain("Review");
    expect(
      (yield* dh.run("views", "remove", view.id, "-e", personal.id)).code,
    ).toBe(0);
    expect(
      (yield* dh.run("views", "list", "-e", personal.id, "--json")).stdout,
    ).not.toContain("Review");
  }),
);
