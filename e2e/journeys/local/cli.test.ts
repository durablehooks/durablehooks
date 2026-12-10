/**
 * A developer uses `dh` itself: with no flags, with a mistake, with no stack
 * running, in a script, and asking for help.
 *
 * The documented promises:
 * - After `dh use local`, `dh` talks to the local stack and the local
 *   environment (CONTRIBUTING.md, "Run it locally"; README). Told nothing,
 *   it goes to the hosted service (`hosted/first-login.test.ts`).
 * - `--json` prints the API's own encoding (CONTRIBUTING.md), and a command
 *   that changes something says where on stderr, so stdout stays exactly
 *   the result (docs/definition.md, "CLI target"; AGENTS.md).
 * - When nothing answers at the local stack's address, it says so and how
 *   to start one (`dh`'s own message).
 * - Every command describes itself with `--help`.
 *
 * A message for a person is plain words: never a stack trace.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { gap, journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Ports from "../../support/Ports.ts";

/** A stack trace's frames, as Bun and Effect print them. */
const stackFrame = /^\s+at .+[:(]/m;

/** Whether all of `text` is one JSON value. */
const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** The subcommands a help text lists, by their first name. */
const subcommandsIn = (help: string): ReadonlyArray<string> => {
  const section = help.split(/^SUBCOMMANDS$/m)[1] ?? "";
  return section
    .split("\n")
    .map((line) => /^ {2}([a-z][a-z-]*)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
};

journey(
  "after dh use local, plain commands go to the local stack and its local environment",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const dh = yield* Dh.make({ local: open });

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
  "an identifier that names nothing exits non-zero with a plain message",
  Effect.gen(function* () {
    const dh = yield* Dh.make({
      local: yield* OpenStack,
      environment: yield* Names.environment,
    });
    const cases = [
      [
        ["requests", "get", "req_01M8F9MCJBW473FFFN7ETJA5S0"],
        "No request req_01M8F9MCJBW473FFFN7ETJA5S0 in this environment.",
      ],
      [
        ["deliveries", "get", "dlv_01M8F9MCJBW473FFFN7ETJA5S0"],
        "No delivery dlv_01M8F9MCJBW473FFFN7ETJA5S0 in this environment.",
      ],
    ] as const;
    for (const [args, says] of cases) {
      const result = yield* dh.run(...args);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr.trim()).toBe(says);
    }
    // Not even shaped like one: refused before anything is asked.
    const malformed = yield* dh.run("requests", "get", "nonsense");
    expect(malformed.code).toBe(1);
    expect(malformed.stderr).toContain(
      'Invalid value for argument <request-id>: "nonsense"',
    );
    expect(malformed.stderr).not.toMatch(stackFrame);
  }),
);

journey(
  "a --limit out of range is refused with a plain message",
  Effect.gen(function* () {
    const dh = yield* Dh.make({
      local: yield* OpenStack,
      environment: yield* Names.environment,
    });
    const result = yield* dh.run("requests", "list", "--limit", "101");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("100");
    expect(result.stderr).not.toMatch(stackFrame);
  }),
);

journey(
  "with no stack running, dh says nothing answered and how to start one",
  Effect.gen(function* () {
    const port = yield* Ports.free;
    const dh = yield* Dh.make({
      local: yield* OpenStack,
      env: { DURABLEHOOKS_DEV_API_PORT: String(port) },
    });
    const result = yield* dh.run("requests", "list");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `Nothing answered at http://localhost:${port}.\nStart the local stack (bun run dev), or pass --api-url.\n`,
    );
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
  "--json with a mistyped identifier prints nothing on stdout",
  Effect.gen(function* () {
    const dh = yield* Dh.make({
      local: yield* OpenStack,
      environment: yield* Names.environment,
    });
    const result = yield* dh.run("requests", "get", "nonsense", "--json");
    expect(result.code).toBe(1);
    yield* gap(() => expect(result.stdout).toBe(""));
  }),
  {
    failing:
      "a usage error prints the command's whole help on stdout as well as on stderr, so a script reading --json gets help text",
  },
);

journey(
  "--help describes every command and subcommand",
  Effect.gen(function* () {
    const dh = yield* Dh.make({ local: yield* OpenStack });
    const root = yield* dh.run("--help");
    expect(root.code).toBe(0);
    const groups = subcommandsIn(root.stdout);
    expect(groups).toEqual([
      "send",
      "trigger",
      "verify",
      "tail",
      "requests",
      "deliveries",
      "issues",
      "activity",
      "apply",
      "routing",
      "login",
      "use",
      "logout",
      "whoami",
      "workspaces",
      "environments",
      "keys",
      "secrets",
      "alerts",
      "listen",
      "listener",
    ]);
    // Each group's help, at once, gives the group and its subcommands.
    const groupHelp = yield* Effect.forEach(
      groups,
      (group) =>
        Effect.map(dh.run(group, "--help"), (help) => ({ group, help })),
      { concurrency: "unbounded" },
    );
    const subcommands = groupHelp.flatMap(({ group, help }) =>
      subcommandsIn(help.stdout).map((sub) => [group, sub]),
    );
    const subHelp = yield* Effect.forEach(
      subcommands,
      (command) =>
        Effect.map(dh.run(...command, "--help"), (help) => ({ command, help })),
      { concurrency: "unbounded" },
    );
    expect(subcommands.length).toBeGreaterThan(10);
    for (const { command, help } of [
      ...groupHelp.map(({ group, help }) => ({ command: [group], help })),
      ...subHelp,
    ]) {
      expect({ command, code: help.code, stderr: help.stderr }).toEqual({
        command,
        code: 0,
        stderr: "",
      });
      expect(help.stdout).toContain(`USAGE\n  dh ${command.join(" ")}`);
      expect(help.stdout).toContain("DESCRIPTION");
    }
  }),
);
