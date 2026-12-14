/**
 * `dh` as npm would install it: the package built (`scripts/BuildPackage.ts`),
 * packed with `npm pack`, installed from the tarball into a project of its
 * own with a real `node_modules`, and run with Node as a person would run
 * it, by its two names.
 *
 * What it proves: the bundle runs with nothing of this repository beside
 * it; `durablehooks/config` loads from `node_modules` (Node strips no
 * types there, so it must be JavaScript) and type-checks a config file;
 * told nothing, `dh` goes to the hosted API; and the install needs no
 * network, since the package has no dependencies (it is installed
 * `--offline`, with the registry pointed at nothing).
 *
 * It needs Node 22.18 or later and its `npm` (`support/Node.ts`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { Schema } from "effect";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPackage } from "../scripts/BuildPackage.ts";
import { findNode, pathWith, required, sentence } from "./support/Node.ts";

const node = findNode();
const missing =
  node._tag === "Missing"
    ? node.why
    : node.npm === undefined
      ? `${node.path} has no npm beside it`
      : undefined;
const skipped = missing !== undefined && !required;

if (skipped) {
  console.warn(sentence("the installed package", missing));
}

let directory = "";
let project = "";

/** Nothing answers here: a registry no install may reach. */
const nowhere = "http://127.0.0.1:9";

const run = async (
  command: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly input?: string;
    readonly env?: Record<string, string>;
  },
) => {
  if (node._tag === "Missing") {
    throw new Error(`No Node: ${node.why}.`);
  }
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: {
      PATH: pathWith(node.path),
      HOME: join(directory, "home"),
      DURABLEHOOKS_CONFIG_DIR: join(directory, "config"),
      npm_config_cache: join(directory, "npm-cache"),
      npm_config_registry: nowhere,
      npm_config_update_notifier: "false",
      ...options.env,
    },
    stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
};

/** An installed command, run through its shebang with this Node first. */
const installed = (
  name: "dh" | "durablehooks",
  args: ReadonlyArray<string>,
  env: Record<string, string> = {},
) =>
  run([join(project, "node_modules", ".bin", name), ...args], {
    cwd: project,
    env,
  });

const config = (body: string) =>
  `import { defineConfig } from "durablehooks/config";\n\nexport default defineConfig(${body});\n`;

describe.skipIf(skipped)("the package npm would install", () => {
  beforeAll(async () => {
    expect(missing, "the installed package needs Node and npm").toBeUndefined();
    directory = await mkdtemp(join(tmpdir(), "dh-package-"));
    const built = join(directory, "package");
    await buildPackage(built);

    const packed = await run(
      [
        node._tag === "Found" ? (node.npm ?? "npm") : "npm",
        "pack",
        "--pack-destination",
        directory,
        "--ignore-scripts",
      ],
      { cwd: built },
    );
    expect(packed.code, packed.stderr).toBe(0);
    const tarball = (await readdir(directory)).find((name) =>
      name.endsWith(".tgz"),
    );
    expect(tarball).toBeDefined();

    project = join(directory, "project");
    await Bun.write(
      join(project, "package.json"),
      JSON.stringify({ name: "project", private: true, type: "module" }),
    );
    const install = await run(
      [
        node._tag === "Found" ? (node.npm ?? "npm") : "npm",
        "install",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        join(directory, tarball ?? ""),
      ],
      { cwd: project },
    );
    expect(install.code, install.stderr).toBe(0);
  }, 120_000);

  afterAll(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("is installed as files, with nothing of the workspace and no dependencies", async () => {
    const at = join(project, "node_modules", "durablehooks");
    expect((await lstat(at)).isSymbolicLink()).toBe(false);
    expect([...(await readdir(at))].sort()).toEqual([
      "LICENSE",
      "NOTICE",
      "README.md",
      "THIRD-PARTY-NOTICES.md",
      "config.d.ts",
      "config.js",
      "dh.js",
      "package.json",
      "sdk.d.ts",
      "sdk.js",
      "skills",
    ]);
    expect(
      await readFile(join(at, "skills/durablehooks/SKILL.md"), "utf8"),
    ).toContain("dh mcp --dev");
    const skill = join(at, "skills/test-webhooks");
    const entry = await readFile(join(skill, "SKILL.md"), "utf8");
    expect(entry).toStartWith("---\nname: test-webhooks\n");
    expect(entry).toContain("dh mcp --dev");
    expect(await readFile(join(skill, "agents/openai.yaml"), "utf8")).toContain(
      "$test-webhooks",
    );
    expect(entry).toContain("scripts/github-pr.jsonl");
    for (const [, reference] of entry.matchAll(
      /\]\(((?:references|scripts)\/[^)]+)\)/g,
    )) {
      expect(await readFile(join(skill, reference ?? ""), "utf8")).toBeTruthy();
    }
    expect((await readdir(join(at, "skills"))).sort()).toEqual([
      "durablehooks",
      "test-webhooks",
    ]);
    const manifest = JSON.parse(
      await readFile(join(at, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      name: "durablehooks",
      description: expect.stringContaining("webhooks"),
      keywords: expect.arrayContaining([
        "webhook-testing",
        "webhook-replay",
        "mcp",
        "agent-skills",
        "stripe",
      ]),
      version: expect.stringMatching(/^0\.0\.\d+$/),
      bin: { dh: "dh.js", durablehooks: "dh.js" },
      repository: {
        type: "git",
        url: "git+https://github.com/durablehooks/durablehooks.git",
        directory: "apps/cli",
      },
      engines: { node: ">=22.18" },
    });
    expect(manifest["dependencies"]).toBeUndefined();
    // What it bundles instead, each under its licence.
    const notices = await readFile(join(at, "THIRD-PARTY-NOTICES.md"), "utf8");
    expect(notices).toContain("## effect ");
    expect(notices).toContain("MIT License");
    expect(await readdir(join(project, "node_modules"))).not.toContain(
      "effect",
    );
    // Names of its services may say `@durablehooks/`; an import may not.
    for (const file of [
      "dh.js",
      "config.js",
      "config.d.ts",
      "sdk.js",
      "sdk.d.ts",
    ]) {
      expect(await readFile(join(at, file), "utf8")).not.toMatch(
        /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']@durablehooks\//,
      );
    }
  });

  test("durablehooks init send writes one subscription and preserves an existing config", async () => {
    const cwd = join(project, "new-app");
    await mkdir(cwd);
    const command = [
      join(project, "node_modules", ".bin", "durablehooks"),
      "init",
      "send",
      "--recipient",
      "acme",
      "--event",
      "invoice.paid",
      "--url",
      "https://example.com/hooks",
    ];
    const options = {
      cwd,
      env: {
        DURABLEHOOKS_HOSTED_API_URL: nowhere,
        DURABLEHOOKS_NO_UPDATE_CHECK: "1",
      },
    };
    const first = await run(command, options);
    expect(first.code, first.stderr).toBe(0);
    const file = join(cwd, "durablehooks.config.ts");
    const written = await readFile(file, "utf8");
    expect(written).toContain('"acme.main"');
    expect(written).toContain('"invoice.paid"');
    expect(written).toContain('"https://example.com/hooks"');
    await writeFile(file, "// keep me");
    const repeated = await run(command, options);
    expect(repeated.code).toBe(1);
    expect(await readFile(file, "utf8")).toBe("// keep me");
  });

  test("the local MCP server delivers a signed Stripe invoice and returns only the result", async () => {
    const env = {
      DURABLEHOOKS_HOSTED_API_URL: nowhere,
      HTTP_PROXY: nowhere,
      NO_PROXY: "",
      NODE_USE_ENV_PROXY: "1",
      DURABLEHOOKS_NO_UPDATE_CHECK: "1",
    };
    let signature: string | null = null;
    let raw = "";
    let key = "";
    const statuses: Array<number> = [];
    const creditedEvents = new Set<string>();
    const credits: string[] = [];
    const readInvoice = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          id: Schema.NonEmptyString,
          data: Schema.Struct({
            object: Schema.Struct({ id: Schema.NonEmptyString }),
          }),
        }),
      ),
    );
    const bodies: string[] = [];
    // Every request is checked as a Stripe handler would, so a tampered
    // body is refused. The accepted one is kept to check its signature.
    const handler = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const header = request.headers.get("stripe-signature") ?? "";
        const body = await request.text();
        const time = /t=(\d+)/.exec(header)?.[1];
        const mac = createHmac("sha256", key)
          .update(time + "." + body)
          .digest("hex");
        const valid = header === "t=" + time + ",v1=" + mac;
        bodies.push(body);
        if (valid) {
          const invoice = readInvoice(body);
          if (!creditedEvents.has(invoice.id)) {
            creditedEvents.add(invoice.id);
            credits.push(invoice.data.object.id);
          }
          signature = header;
          raw = body;
        }
        const status = valid ? 201 : 401;
        statuses.push(status);
        return new Response("private response", { status });
      },
    });
    try {
      const setup = await installed(
        "dh",
        [
          "dev",
          "stripe",
          "--to",
          "localhost:" + handler.port + "/billing",
          "--json",
        ],
        env,
      );
      expect(setup.code, setup.stderr).toBe(0);
      const { signingKeyFile } = JSON.parse(setup.stdout) as {
        signingKeyFile: string;
      };
      key = await readFile(signingKeyFile, "utf8");
      // A second source on the same app keeps the first one's target.
      const second = await installed(
        "dh",
        [
          "dev",
          "analytics",
          "--as",
          "standard-webhooks",
          "--to",
          "localhost:" + handler.port + "/analytics",
        ],
        env,
      );
      expect(second.code, second.stderr).toBe(0);
      const messages = (...calls: ReadonlyArray<object>) =>
        [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          },
          { method: "notifications/initialized" },
          ...calls,
        ]
          .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
          .join("\n") + "\n";
      const input = messages(
        { id: 2, method: "tools/list", params: {} },
        {
          id: 5,
          method: "tools/call",
          params: { name: "list_targets", arguments: {} },
        },
        {
          id: 3,
          method: "tools/call",
          params: {
            name: "trigger_event",
            arguments: { source: "stripe", event: "invoice.paid" },
          },
        },
        {
          id: 4,
          method: "tools/call",
          params: {
            name: "trigger_event",
            arguments: {
              source: "stripe",
              event: "invoice.paid",
              fault: "tampered",
            },
          },
        },
      );
      const result = await run(
        [join(project, "node_modules", ".bin", "dh"), "mcp", "--dev"],
        { cwd: project, input, env },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(raw).toContain("invoice.paid");
      const time = /t=(\d+)/.exec(signature ?? "")?.[1];
      expect(time).toBeDefined();
      const mac = createHmac("sha256", key)
        .update(time + "." + raw)
        .digest("hex");
      expect(String(signature)).toBe("t=" + time + ",v1=" + mac);
      expect(result.stdout).toContain('"status":201');
      // The control is accepted and the tampered copy refused, which is a
      // pass, with the status and fault in the result and a note on what it
      // shows. The client may run the two calls in either order.
      expect([...statuses].sort((a, b) => a - b)).toEqual([201, 401]);
      const faulted = result.stdout
        .split("\n")
        .find((line) => line.includes('"id":4'));
      expect(faulted).toContain('"status":401');
      expect(faulted).toContain('"fault":"tampered"');
      expect(faulted).toContain('"ok":true');
      expect(faulted).toContain("only --fault removed");
      expect(faulted).not.toContain('"isError":true');
      expect(result.stdout).toContain("run_scenario");
      expect(result.stdout).toContain("/analytics");
      expect(result.stdout).toContain("standard-webhooks");
      expect(result.stdout).not.toContain("connect_provider");
      expect(result.stdout + result.stderr).not.toContain(key);
      expect(result.stdout + result.stderr).not.toContain("private response");
      expect(result.stdout + result.stderr).not.toContain(raw);

      // A new event in a clean ledger. Count credits independently of the
      // transport result, which cannot tell whether our handler deduplicates.
      bodies.length = 0;
      statuses.length = 0;
      credits.length = 0;
      creditedEvents.clear();
      const check = await run(
        [join(project, "node_modules", ".bin", "dh"), "mcp", "--dev"],
        {
          cwd: project,
          input: messages({
            id: 6,
            method: "tools/call",
            params: {
              name: "test_webhook",
              arguments: { source: "stripe", event: "invoice.paid" },
            },
          }),
          env,
        },
      );
      expect(check.code, check.stderr).toBe(0);
      expect(statuses).toEqual([201, 201, 401]);
      expect(bodies).toEqual([raw, raw, raw + "\n"]);
      expect(credits).toEqual([readInvoice(raw).data.object.id]);
      expect(check.stdout).toContain('"applicationEffects":"unverified"');
      expect(check.stdout).toContain('"status":201');
      expect(check.stdout).toContain('"status":401');
      for (const sensitive of [
        key,
        raw,
        signature ?? "",
        "private response",
        ...credits,
      ])
        expect(check.stdout + check.stderr).not.toContain(sensitive);

      // Follow the skill's standalone, offline CLI fallback too. Reusing
      // the file keeps even the fixture timestamps identical.
      const sample = await installed(
        "dh",
        ["example", "stripe", "invoice.paid", "--json"],
        env,
      );
      expect(sample.code, sample.stderr).toBe(0);
      const file = join(directory, "event.json");
      await writeFile(file, sample.stdout);
      const trigger = [
        "trigger",
        "stripe",
        "invoice.paid",
        "--dev",
        "--data",
        "@" + file,
        "--json",
      ];
      const control = await installed("dh", trigger, env);
      expect(control.code, control.stderr).toBe(0);
      expect(credits).toHaveLength(2);
      const duplicate = await installed("dh", trigger, env);
      expect(duplicate.code, duplicate.stderr).toBe(0);
      expect(credits).toHaveLength(2);
      const changed = await installed(
        "dh",
        [...trigger, "--fault", "tampered"],
        env,
      );
      expect(changed.code, changed.stderr).toBe(0);
      expect(statuses.slice(3)).toEqual([201, 201, 401]);
      expect(credits).toHaveLength(2);
      expect(credits[1]).toBe(readInvoice(sample.stdout).data.object.id);
    } finally {
      await handler.stop(true);
      await installed("dh", ["dev", "--stop"], env);
    }
  }, 15000);

  test("dh demo runs the local loop offline, side by side, and leaves nothing behind", async () => {
    // A person with a session, a dh dev target and ambient settings: the
    // demo must use none of them, so every one of them points here.
    const contacted: Array<string> = [];
    using elsewhere = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        contacted.push(new URL(request.url).pathname);
        return new Response("not for the demo", { status: 500 });
      },
    });
    const away = `http://127.0.0.1:${elsewhere.port}`;
    const config = join(directory, "demo-config");
    const temporary = join(directory, "demo-tmp");
    await mkdir(temporary);
    const env = {
      DURABLEHOOKS_CONFIG_DIR: config,
      DURABLEHOOKS_API_KEY: "dh_ambient",
      DURABLEHOOKS_API_URL: away,
      DURABLEHOOKS_HOSTED_API_URL: away,
      npm_config_registry: away,
      HTTP_PROXY: away,
      HTTPS_PROXY: away,
      NO_PROXY: "",
      NODE_USE_ENV_PROXY: "1",
      TMPDIR: temporary,
    };
    const selected = await installed(
      "dh",
      ["dev", "polar", "--to", away.slice("http://".length) + "/mine"],
      env,
    );
    expect(selected.code, selected.stderr).toBe(0);
    await writeFile(
      join(config, "credentials.json"),
      JSON.stringify({
        current: away,
        sessions: { [away]: { token: "dh_session", email: "a@example.com" } },
      }),
    );
    const snapshot = async () => {
      const files: Record<string, string> = {};
      for await (const name of new Bun.Glob("**/*").scan({
        cwd: config,
        dot: true,
      })) {
        files[name] = await readFile(join(config, name), "utf8");
      }
      return files;
    };
    const before = await snapshot();
    try {
      const runs = await Promise.all([
        installed("dh", ["demo", "--json"], env),
        installed("dh", ["demo", "--json"], env),
        installed("dh", ["demo"], env),
        // As npx runs it: dh is not on the PATH afterwards.
        installed("dh", ["demo"], {
          ...env,
          npm_command: "exec",
          npm_lifecycle_event: "npx",
        }),
      ]);
      for (const run of runs) {
        expect(run.code, run.stderr).toBe(0);
        expect(run.stdout + run.stderr).not.toContain("whsec_");
        expect(run.stdout + run.stderr).not.toContain("npx");
      }
      const results = runs.slice(0, 2).map(
        (run) =>
          JSON.parse(run.stdout) as {
            ok: boolean;
            handler: string;
            notifications: ReadonlyArray<string>;
            steps: ReadonlyArray<{
              delivery: string;
              status: number | null;
              handled: string;
            }>;
            next: ReadonlyArray<string>;
          },
      );
      for (const result of results) {
        expect(result.ok).toBe(true);
        expect(
          result.steps.map(({ status, handled }) => [status, handled]),
        ).toEqual([
          [503, "unavailable"],
          [204, "notified"],
          [204, "duplicate"],
          [401, "rejected"],
        ]);
        const [failed, replayed, duplicate, tampered] = result.steps;
        expect(replayed?.delivery).toBe(failed?.delivery ?? "");
        expect(duplicate?.delivery).toBe(failed?.delivery ?? "");
        expect(tampered?.delivery).not.toBe(failed?.delivery);
        expect(result.notifications).toHaveLength(1);
        expect(result.next).toContain(
          "dh trigger polar subscription.active --dev",
        );
        expect(result.next.join("\n")).toContain(
          "dh dev polar --to localhost:3000/webhooks",
        );
      }
      // Concurrent runs share nothing: their own handler, their own history.
      expect(results[0]?.handler).not.toBe(results[1]?.handler);
      expect(results[0]?.steps[0]?.delivery).not.toBe(
        results[1]?.steps[0]?.delivery,
      );
      const human = runs[2]?.stdout ?? "";
      expect(human).toContain("503");
      expect(human).toContain("204");
      expect(human).toContain("401");
      expect(human).toContain("dh dev polar --to localhost:3000/webhooks");
      expect(human).toContain("dh mcp --dev");
      expect(human).toContain("dh trigger polar subscription.active --dev");
      expect(human).toContain("DURABLEHOOKS_SIGNING_SECRET");
      expect(human).not.toContain("npm install");
      const fetched = runs[3]?.stdout ?? "";
      for (const shown of [human, fetched])
        expect(shown).not.toContain("dh replay");
      const lines = fetched.split("\n").map((line) => line.trim());
      expect(lines.indexOf("npm install -g durablehooks")).toBeGreaterThan(-1);
      expect(lines.indexOf("npm install -g durablehooks")).toBeLessThan(
        lines.indexOf("dh dev polar --to localhost:3000/webhooks"),
      );
      expect(
        human.split("\n").filter((line) => line.trim().startsWith("dh ")),
      ).toContain("  dh dev polar --to localhost:3000/webhooks");
      expect(contacted).toEqual([]);
      expect(await snapshot()).toEqual(before);
      expect(await readdir(temporary)).toEqual([]);
    } finally {
      await installed("dh", ["dev", "--stop"], env);
    }
  }, 30000);

  test("runs as dh and as durablehooks", async () => {
    for (const name of ["dh", "durablehooks"] as const) {
      const { code, stdout } = await installed(name, ["--help"]);
      expect(code).toBe(0);
      expect(stdout).toContain("dh <subcommand>");
    }
    const version = await installed("dh", ["--version"]);
    expect(version.stdout).toMatch(/^dh v0\.0\.\d+\n$/);
  });

  test("told nothing, it goes to the hosted API", async () => {
    const { code, stderr } = await installed("dh", ["requests", "list"]);
    expect(code).toBe(1);
    expect(stderr).toBe(
      "Not logged in to https://api.durablehooks.com.\nLog in: dh login (or pass --api-key)\n",
    );
  });

  test("dh apply loads durablehooks/config from node_modules and sends the routing", async () => {
    const applied: Array<unknown> = [];
    using api = Bun.serve({
      port: 0,
      async fetch(request) {
        if (
          request.method === "PUT" &&
          new URL(request.url).pathname.endsWith("/routing")
        ) {
          applied.push(await request.json());
        }
        // Enough to end the command once the routing has been sent.
        return Response.json({ _tag: "Unexpected" }, { status: 500 });
      },
    });
    await writeFile(
      join(project, "durablehooks.config.ts"),
      config(`{
  sources: { stripe: { verify: { as: "stripe", mode: "report" } } },
  destinations: { app: { url: "http://localhost:3000/hooks", via: "listen" } },
  connections: [{ source: "stripe", destination: "app" }],
}`),
    );

    await installed("dh", [
      "apply",
      "--api-url",
      `http://127.0.0.1:${api.port}`,
      "--api-key",
      "dh_test",
      "-e",
      "env_00000000000000000000000001",
    ]);

    expect(applied).toEqual([
      expect.objectContaining({
        sources: { stripe: { verify: { as: "stripe", mode: "report" } } },
        destinations: { app: expect.objectContaining({ via: "listen" }) },
      }),
    ]);
  });

  test("its config types check a config file, and refuse a wrong one", async () => {
    await writeFile(
      join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "nodenext",
          moduleResolution: "nodenext",
          target: "es2022",
          noEmit: true,
          allowImportingTsExtensions: true,
        },
        include: ["*.config.ts"],
      }),
    );
    await writeFile(
      join(project, "good.config.ts"),
      config(`{
  sources: { stripe: { verify: "stripe" }, github: { verify: { as: "hmac", algorithm: "sha256", encoding: "hex", signature: { header: "x-hub-signature-256", prefix: "sha256=" }, signed: ["body"] } } },
  destinations: { app: { url: "https://example.com/hooks", timeoutSeconds: 10 } },
  connections: [{ source: "stripe", destination: "app" }],
}`),
    );
    await writeFile(
      join(project, "sdk.config.ts"),
      `
      import {createClient} from "durablehooks/sdk";
      const client=createClient<{"invoice.paid":{amount:number}}>(
        {environmentId:"env_00000000000000000000000000",apiKey:"local"}
      );
      client.publish({recipient:"acme",type:"invoice.paid",id:"inv_1",data:{amount:2}});
      // @ts-expect-error payload follows the selected event type
      client.publish({recipient:"acme",type:"invoice.paid",id:"inv_1",data:{amount:"two"}});
      // @ts-expect-error the subscriber accepts declared event types only
      client.subscribe({recipient:"acme",url:"https://example.com",events:["typo"]});
    `,
    );
    const sdk = Bun.spawnSync([process.execPath, "check", "sdk.config.ts"], {
      cwd: project,
    });
    expect(sdk.exitCode, sdk.stdout.toString()).toBe(0);
    const good = Bun.spawnSync([process.execPath, "check", "good.config.ts"], {
      cwd: project,
    });
    expect(good.exitCode, good.stdout.toString()).toBe(0);

    await writeFile(
      join(project, "bad.config.ts"),
      config(`{
  sources: { stripe: { verify: "strpe" } },
  destinations: { app: { url: "https://example.com/hooks" } },
  connections: [{ source: "stripe", destination: "ap" }],
}`),
    );
    const bad = Bun.spawnSync(
      [process.execPath, "check", "--no-pretty", "bad.config.ts"],
      { cwd: project },
    );
    const said = bad.stdout.toString() + bad.stderr.toString();
    expect(bad.exitCode).not.toBe(0);
    expect(said).toContain('"strpe"');
    expect(said).toContain('"ap"');
  });

  test("asks npm nothing when its output is not a terminal", async () => {
    const asked: Array<string> = [];
    using registry = Bun.serve({
      port: 0,
      fetch(request) {
        asked.push(new URL(request.url).pathname);
        return Response.json({ version: "9.9.9" });
      },
    });
    const { code, stderr } = await installed("dh", ["--help"], {
      npm_config_registry: `http://127.0.0.1:${registry.port}`,
    });
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(asked).toEqual([]);
  });
});
