/**
 * A developer uses `dh` itself: pointed at the local stack, and in a
 * script.
 *
 * The documented promises:
 * - After `dh use local`, `dh` talks to the local stack and the local
 *   environment (CONTRIBUTING.md, "Run it locally"; README). Told nothing,
 *   it goes to the hosted service (`hosted/sign-in-page.e2e.ts`). On a
 *   stack with sign-in off there is nothing to sign in to: `dh login` says
 *   so and stores nothing.
 * - `--json` prints the API's own encoding (CONTRIBUTING.md), and a command
 *   that changes something says where on stderr, so stdout stays exactly
 *   the result (docs/definition.md, "CLI target"; AGENTS.md).
 * - `dh fixtures capture` masks the body and says how the stored verdict
 *   was checked, so local sends can be signed the same way
 *   (apps/web/content/docs/local-development.md).
 *
 * Proven a layer down, against `dh` as a process and a stand-in API
 * (`apps/cli/test/Program.test.ts`): an identifier that names nothing, or
 * is not shaped like one, exits 1 with a plain message and no stack trace;
 * a `--limit` out of range is refused; with nothing answering at the local
 * stack's address it says so and how to start one; `--json` with a
 * mistyped identifier still prints help on stdout (a known gap there); and
 * every command and subcommand describes itself with `--help`.
 */
import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** Whether all of `text` is one JSON value. */
const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

journey(
  "dh login on the local stack stores nothing; after dh use local, plain commands go to the local stack and its local environment",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const dh = yield* Dh.make({ local: open });

    // Signing in: there is nothing to sign in to, and nothing is stored.
    const credentials = join(dh.configDir, "credentials.json");
    const remembered = readFileSync(credentials, "utf8");
    const login = yield* dh.run(
      "--api-url",
      open.apiUrl,
      "login",
      "--no-browser",
    );
    expect(login.code).toBe(0);
    expect(login.stdout).toContain(
      `Sign-in is off on ${open.apiUrl}; no login needed.`,
    );
    expect(login.stderr).not.toContain("/device?user_code=");
    expect(readFileSync(credentials, "utf8")).toBe(remembered);

    const used = yield* dh.run("use", "local");
    expect(used.code).toBe(0);
    expect(used.stdout).toBe(`Using the local stack (${open.apiUrl})\n`);
    const who = yield* dh.run("whoami");
    expect(who.code).toBe(0);
    expect(who.stdout).toContain("Sign-in off: every request is allowed");
    expect(who.stdout).toContain(`${open.apiUrl} (local stack)`);
    expect(who.stdout).toMatch(/environment\s+local/);

    // A webhook sent to `/in/local` is there for a plain command.
    const source = yield* Names.word(8);
    const emitted = yield* acme.emit({
      to: `${open.ingestUrl}/in/local/${source}`,
      json: { plain: true },
    });
    const { id } = yield* Accepted.of(emitted);
    const shown = yield* dh.run("requests", "get", id);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain(`/${source}`);
  }),
);

journey(
  "--json prints only JSON on stdout, and where a change was made goes to stderr",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: acme.hook(yield* Names.receiver("app")) } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const applied = yield* dh.run("apply", "--json");
    expect(applied.code).toBe(0);
    expect(isJson(applied.stdout)).toBe(true);
    expect(applied.stderr).toBe(`→ ${environment} at ${open.apiUrl}\n`);

    for (const args of [
      ["routing"],
      ["requests", "list"],
      ["requests", "list", "--deliveries", "failed", "--since", "24h"],
      ["deliveries", "list"],
      ["deliveries", "count", "--status", "failed"],
      ["deliveries", "list", "--status", "failed", "--destination", "app"],
      ["activity"],
      ["activity", "--window", "7d"],
      ["whoami"],
    ]) {
      const result = yield* dh.run(...args, "--json");
      expect({ args, code: result.code, stderr: result.stderr }).toEqual({
        args,
        code: 0,
        stderr: "",
      });
      expect(isJson(result.stdout)).toBe(true);
    }
  }),
);

journey(
  "a custom source rejects unsigned events before connecting and a replay reaches the handler again",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: {
        ANALYTICS_SECRET:
          "whsec_" +
          Buffer.from("local-synthetic-sender-key").toString("base64"),
      },
    });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default {
      sources: {analytics: {verify: "standard-webhooks"}},
      destinations: {},
      connections: []
    };`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    expect(
      (yield* dh.run(
        "secrets",
        "set",
        "analytics",
        "--from-env",
        "ANALYTICS_SECRET",
      )).code,
    ).toBe(0);
    const probe = (...flags: string[]) =>
      dh.run("trigger", "analytics", "--data", "{}", ...flags, "--json");
    const unsigned = yield* probe("--fault", "unsigned");
    expect(unsigned.code, unsigned.stderr).toBe(0);
    expect(JSON.parse(unsigned.stdout)).toMatchObject({
      held: true,
      deliveries: [],
      verification: { status: "failed" },
    });
    const signed = yield* probe();
    expect(signed.code, signed.stderr).toBe(0);
    expect(JSON.parse(signed.stdout)).toMatchObject({
      held: false,
      deliveries: [],
      verification: { status: "verified" },
    });
    // Managed test events, even those with correct signatures, are
    // separate from webhooks received at the public ingest address.
    for (const origin of ["test", "sender"] as const) {
      const filtered = yield* dh.run(
        "requests",
        "list",
        "--source",
        "analytics",
        "--origin",
        origin,
        "--json",
      );
      expect(filtered.code, filtered.stderr).toBe(0);
      expect(JSON.parse(filtered.stdout).items).toHaveLength(
        origin === "test" ? 2 : 0,
      );
    }

    const receiver = yield* Names.receiver("analytics");
    const connection = yield* dh.run(
      "connect",
      "custom",
      "--source",
      "analytics",
      "--verify",
      "standard-webhooks",
      "--url",
      acme.hook(receiver),
      "--json",
    );
    expect(connection.code).toBe(0);
    expect(connection.stdout).toContain(
      open.ingestUrl + "/in/" + environment + "/analytics",
    );
    const rejected = yield* probe("--fault", "unsigned");
    expect(JSON.parse(rejected.stdout)).toMatchObject({
      held: true,
      deliveries: [],
    });
    const result = yield* dh.run(
      "trigger",
      "analytics",
      "--data",
      '{"type":"custom.test"}',
      "--wait",
      "--json",
    );
    expect(result.code).toBe(0);
    const requestId = result.stdout.match(/req_\w+/)?.[0] ?? "";
    const captured = yield* dh.run(
      "fixtures",
      "capture",
      requestId,
      "--name",
      "regression",
      "--json",
    );
    expect(captured.code, captured.stderr).toBe(0);
    expect(captured.stdout + captured.stderr).not.toContain("custom.test");
    // The verdict the API stored says how to sign local sends, never the
    // sender's values (apps/cli/test/MaskedFixture.test.ts).
    const told = JSON.parse(captured.stdout) as {
      verification: string | null;
      checkedAs: string | null;
      placeholders: boolean;
      hints: ReadonlyArray<string>;
    };
    expect(told).toMatchObject({
      verification: "verified",
      checkedAs: "standard-webhooks",
      placeholders: true,
    });
    expect(told.hints.join("\n")).toContain(
      "dh dev analytics --as standard-webhooks --to <address>",
    );
    // `dh use local` is the target, so the timeline needs only -e.
    expect(told.hints).toContain(
      "Check the original error first: dh timeline " +
        requestId +
        " --summary -e " +
        environment,
    );
    expect(told.hints.join("\n")).toContain("fails the way the original did");
    expect(told.hints.join("\n")).not.toMatch(/skip|unsigned/i);
    const fixture = readFileSync(
      join(dh.workDir, ".durablehooks/fixtures/analytics/regression.json"),
      "utf8",
    );
    expect(JSON.parse(fixture)).toEqual({ type: "[redacted]" });
    const id = result.stdout.match(/dlv_\w+/)?.[0] ?? "";
    expect(id).not.toBe("");
    const again = yield* dh.run("deliveries", "replay", id, "--json");
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ id, status: "pending" });
    const seen = yield* acme.received(receiver, { wait: 2, timeout: 30000 });
    expect(seen.count).toBe(2);
    for (const r of seen.requests)
      expect(Buffer.from(r.bodyBase64, "base64").toString()).toBe(
        '{"type":"custom.test"}',
      );
  }),
);

journey(
  "dh init receives real test webhooks without a session, and only the creating CLI can inspect them",
  Effect.gen(function* () {
    const local = yield* OpenStack;
    const dh = yield* Dh.make({ local });
    const first = yield* dh.run("init", "receive");
    expect(first.code, first.stderr).toBe(0);
    const url = first.stdout.trim();
    expect(url.startsWith(local.ingestUrl + "/try/")).toBe(true);
    const posted = yield* Effect.promise(() =>
      fetch(url, { method: "POST", body: '{"type":"invoice.paid"}' }),
    );
    expect(posted.status).toBe(200);
    const again = yield* dh.run("init", "receive");
    expect(again.stdout === first.stdout).toBe(true);
    const read = yield* dh.run("inbox", "--guest");
    expect(read.code, read.stderr).toBe(0);
    expect(read.stdout).toContain("invoice.paid");
    const other = yield* Dh.make({ local });
    const denied = yield* other.run("inbox", "--guest");
    expect(denied.code).toBe(1);
    expect(denied.stdout).toBe("");
  }),
);

journey(
  "an agent can run sandbox checks without changing its private inbox",
  Effect.gen(function* () {
    const local = yield* OpenStack;
    const dh = yield* Dh.make({ local });
    const before = yield* dh.run("init", "receive");
    expect(before.code).toBe(0);
    const report = yield* dh.run("sandbox", "check", "--json");
    expect(report.code, report.stderr).toBe(0);
    expect(report.stdout).toContain('"ok": true');
    expect(report.stdout).toContain("Duplicate ignored");
    expect(report.stdout).not.toContain("/try/");
    expect(report.stdout).not.toContain("whsec_");
    for (const command of ["receive", "replay", "status"]) {
      const run = yield* dh.run("sandbox", command, "--json");
      expect(run.code, run.stderr).toBe(0);
      expect(run.stdout).not.toContain("/try/");
      expect(run.stdout).not.toContain('"config"');
      if (command === "replay") expect(run.stdout).toContain("Access granted");
    }
    expect((yield* dh.run("sandbox", "pair", "--json")).code).toBe(1);
    expect((yield* dh.run("init", "receive")).stdout === before.stdout).toBe(
      true,
    );
  }),
);
