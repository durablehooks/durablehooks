/** A customer outside the checkout can test a handler with no account or provider. */
import { expect, test } from "bun:test";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Schema } from "effect";
import { Summary } from "../src/Development.ts";
import { Listed } from "../src/ProjectFixtures.ts";
import * as Trigger from "../src/Trigger.ts";
import { createHmac } from "node:crypto";

/** Run dh from source in a directory, with a private config directory and
 * a hosted API that records whether anything reached it. */
const cli =
  (config: string, hosted: string) =>
  async (cwd: string, args: ReadonlyArray<string>, input?: string) => {
    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../src/main.ts"), ...args],
      {
        cwd,
        env: {
          PATH: process.env["PATH"] ?? "",
          DURABLEHOOKS_CONFIG_DIR: config,
          DURABLEHOOKS_HOSTED_API_URL: hosted,
          DURABLEHOOKS_API_KEY: "ambient-key",
          DURABLEHOOKS_NO_UPDATE_CHECK: "1",
        },
        stdin: input === undefined ? "ignore" : Buffer.from(input),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(out + err).not.toContain("whsec_");
    return { code, out, err };
  };

// Keep each journey's processes and traffic independent. In particular,
// routing errors cannot consume the 500 used to prove signed replay.
const project = async (failFirst = false) => {
  const base = await mkdtemp(join(tmpdir(), "dh-dev-"));
  const root = join(base, "app");
  const other = join(base, "other");
  const nested = join(root, "nested");
  const sub = join(other, "sub");
  await mkdir(nested, { recursive: true });
  await mkdir(sub, { recursive: true });
  const seen: {
    id: string | null;
    body: string;
    signature: string | null;
    time: string | null;
    event: string | null;
    delivery: string | null;
    hub: string | null;
  }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const h = request.headers;
      seen.push({
        id: h.get("webhook-id"),
        body: await request.text(),
        signature: h.get("webhook-signature"),
        time: h.get("webhook-timestamp"),
        event: h.get("x-github-event"),
        delivery: h.get("x-github-delivery"),
        hub: h.get("x-hub-signature-256"),
      });
      return new Response("private customer data", {
        status: failFirst && seen.length === 1 ? 500 : 200,
      });
    },
  });

  const command = cli(join(base, "config"), "http://127.0.0.1:1");
  const run = async (cwd: string, ...args: string[]) => {
    const result = await command(cwd, [...args, "--json"]);
    expect(result.out + result.err).not.toContain("private customer data");
    return result;
  };
  const ok = async (...args: Parameters<typeof run>) => {
    const r = await run(...args);
    expect(r.code, r.err).toBe(0);
    return r.out;
  };

  // `dh mcp --dev` from source, given a whole session on stdin.
  const mcp = (cwd: string, input: string) =>
    command(cwd, ["mcp", "--dev"], input);

  return {
    root,
    other,
    nested,
    sub,
    seen,
    server,
    run,
    ok,
    mcp,
    async [Symbol.asyncDispose]() {
      await server.stop(true);
      await rm(base, { recursive: true, force: true });
    },
  };
};

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Summary));
/** What the tests read of a GitHub `workflow_run` body. */
const decodeRun = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      workflow_run: Schema.Struct({
        id: Schema.Number,
        run_number: Schema.Number,
        run_attempt: Schema.Number,
        conclusion: Schema.String,
        path: Schema.String,
      }),
    }),
  ),
);

test("nested folders find their own project and conflicting targets never send", async () => {
  await using app = await project();
  const { root, other, nested, run, ok, server, seen } = app;
  expect((await run(root, "dev", "--to", "https://example.org")).code).toBe(1);
  const session = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ signingKeyFile: Schema.String })),
  )(await ok(root, "dev", "polar", "--to", server.url.href));
  expect(await ok(root, "dev")).toContain(session.signingKeyFile);
  const misplaced = await run(
    other,
    "trigger",
    "polar",
    "subscription.created",
    "--dev",
  );
  expect(misplaced.code).toBe(1);
  expect(misplaced.err).toContain("Run dh dev");
  expect(
    (await run(root, "trigger", "--dev", "--hosted", "--data", "{}")).code,
  ).toBe(1);

  expect(await ok(nested, "dev")).toContain(session.signingKeyFile);
  for (const target of [
    ["-e", "env_00000000000000000000000000"],
    ["--api-url", "http://127.0.0.1:1"],
  ]) {
    const conflict = await run(
      nested,
      "trigger",
      "polar",
      ...target,
      "--data",
      "{}",
    );
    expect(conflict.err).toContain("--hosted");
    expect(conflict.err).toContain("--dev");
    expect(conflict.code).toBe(1);
  }
  expect(seen).toHaveLength(0);
  expect(
    (await run(nested, "trigger", "--wait", "--data", "{}")).err,
  ).toContain("--wait");
  expect(
    (await run(other, "trigger", "polar", "--hosted", "--repeat", "2")).err,
  ).toContain("--repeat");

  expect(seen).toHaveLength(0);
}, 30000);

test("isolated projects simulate, fail, inspect and replay the same signed event", async () => {
  await using app = await project(true);
  const { root, other, nested, run, ok, server, seen } = app;
  const session = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ signingKeyFile: Schema.String })),
  )(await ok(root, "dev", "polar", "--to", server.url.href));
  const first = await run(nested, "trigger", "polar", "subscription.created");
  expect(first.code).toBe(1);
  const delivery = decode(first.out);
  expect(delivery.attempts[0]?.status).toBe(500);
  expect((await run(other, "inspect", "latest")).code).toBe(1);
  const replayed = decode(await ok(root, "replay", delivery.id));
  expect(replayed.attempts.map((a) => a.status)).toEqual([500, 200]);
  expect(seen[0]?.body).toBe(seen[1]?.body);
  expect(seen[0]?.id).toBe(seen[1]?.id);
  const key = (await readFile(session.signingKeyFile, "utf8")).trim().slice(6);
  const signed = seen[0]!;
  expect(signed.signature).toBe(
    "v1," +
      createHmac("sha256", Buffer.from(key, "base64"))
        .update([signed.id, signed.time, signed.body].join("."))
        .digest("base64"),
  );
  await ok(root, "scenario", "polar", "subscription-lifecycle");
  const resource = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
    ),
  );
  const lifecycle = seen.slice(2).map((s) => resource(s.body).data.id);
  expect(lifecycle.length).toBeGreaterThan(2);
  expect(new Set(lifecycle).size).toBe(1);
}, 30000);

const addFixture = async (other: string) => {
  const folder = join(other, ".durablehooks/fixtures/books");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "paid.json"), '{"amount":12}');

  return folder;
};

test("project fixtures repeat, mask and stay apart from another project's history", async () => {
  await using app = await project();
  const { root, other, sub, run, ok, server, seen } = app;
  await ok(root, "dev", "polar", "--to", server.url.href);
  await ok(root, "trigger", "polar", "subscription.created", "--dev");
  await ok(other, "dev", "books", "--to", server.url.href);
  const folder = await addFixture(other);
  const repeated = decode(
    await ok(sub, "trigger", "books", "paid", "--repeat", "2"),
  );
  expect(repeated.attempts).toHaveLength(2);
  expect(decode(await ok(sub, "inspect", repeated.id)).attempts).toEqual(
    repeated.attempts,
  );
  expect(seen.at(-1)?.body).toBe('{"amount":12}');
  expect(seen.at(-1)?.body).toBe(seen.at(-2)?.body);
  expect(String(decode(await ok(other, "inspect", "latest")).source)).toBe(
    "books",
  );
  expect(String(decode(await ok(root, "inspect", "latest")).source)).toBe(
    "polar",
  );
  await ok(sub, "fixtures", "save", "latest", "--name", "copy");
  expect(JSON.parse(await readFile(join(folder, "copy.json"), "utf8"))).toEqual(
    { amount: 0 },
  );
  expect(
    (
      await run(
        other,
        "fixtures",
        "save",
        "latest",
        "--name",
        "copy",
        "--reviewed",
      )
    ).code,
  ).toBe(1);
  expect(await ok(other, "events", "shopify")).toContain("orders/paid");
  expect(await ok(other, "example", "shopify", "orders/paid")).toContain(
    "financial_status",
  );
  expect((await run(other, "example", "books", "../books/paid")).code).toBe(1);
}, 30000);

test("examples work with destination signatures, source aliases and project files", async () => {
  await using app = await project();
  const { other, sub, server, seen, ok, run } = app;
  await addFixture(other);
  // A new handler using the destination secret still receives the provider's event.
  await ok(
    other,
    "dev",
    "github",
    "--as",
    "standard-webhooks",
    "--to",
    server.url.href,
  );
  expect(await ok(sub, "events", "github")).toContain("push");
  expect(await ok(sub, "example", "github", "push")).toContain("repository");
  await ok(sub, "trigger", "github", "push", "--dev");
  expect(seen.at(-1)?.signature).toStartWith("v1,");
  expect(seen.at(-1)?.body).toContain("repository");
  // A project can name a source after its purpose, just like managed setup.
  await ok(other, "dev", "books", "--as", "polar", "--to", server.url.href);
  const events = await ok(sub, "events", "books");
  expect(events).toContain("subscription.active");
  expect(events).toContain("paid");
  expect(await ok(sub, "example", "books", "subscription.active")).toContain(
    "subscription.active",
  );
  const invoice = decode(
    await ok(sub, "trigger", "books", "subscription.active", "--dev"),
  );
  expect(String(invoice.source)).toBe("books");
  expect(seen.at(-1)?.signature).toStartWith("v1,");
  await ok(other, "scenario", "books", "subscription-lifecycle");
  expect(seen.at(-1)?.body).toContain("subscription.revoked");
  await ok(other, "dev", "--stop");
  expect((await run(other, "inspect", "latest")).code).toBe(1);
}, 30000);

test("a provider's bundled events browse offline: no project, session, file or request", async () => {
  const base = await mkdtemp(join(tmpdir(), "dh-browse-"));
  const empty = join(base, "empty");
  await mkdir(empty);
  let asked = 0;
  const hosted = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      asked++;
      return new Response(null, { status: 500 });
    },
  });
  try {
    const command = cli(join(base, "config"), hosted.url.origin);
    for (const args of [
      ["trigger", "--as", "github", "--list"],
      ["trigger", "--as", "github"],
      ["--local", "trigger", "--as", "github", "--list"],
    ]) {
      const listed = await command(empty, args);
      expect(listed.code, listed.err).toBe(0);
      expect(listed.err).toBe("");
      expect(listed.out).toContain(
        "workflow_run.completed.rerun  The same CI run passed when rerun",
      );
      expect(listed.out).toContain(
        "Locally: dh dev github --to localhost:3000/webhooks, then dh trigger --dev github <event>",
      );
    }
    const json = await command(empty, ["trigger", "--as", "github", "--json"]);
    expect(json.code, json.err).toBe(0);
    expect(JSON.parse(json.out)).toContainEqual({
      provider: "github",
      event: "workflow_run.completed",
      description: "CI failed on a pull request, on the run's first attempt",
    });
    const unknown = await command(empty, [
      "trigger",
      "--as",
      "gitlab",
      "--list",
    ]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("--as takes: stripe, github, shopify, polar");
    // Without a provider, the refusal says how to browse one.
    const bare = await command(empty, ["trigger", "--list"]);
    expect(bare.code).toBe(1);
    expect(bare.err).toContain("dh trigger --as github --list");
    // Every call that main.ts leaves the update check out of stays
    // offline: it browses, or refuses what was asked with it.
    for (const [args, refusal] of [
      [["--as", "github", "--dev", "--hosted"], "Choose one of --dev"],
      [["--as", "github", "--local", "--hosted"], "Choose one of --dev"],
      [["--as", "github", "--repeat", "1"], "takes only --list and --json"],
      [["--as", "github", "--dev"], "takes only --list and --json"],
      [["--as", "github", "--hosted", "--list"], "takes only --list"],
      [["--as", "github", "-d", "{}"], "takes only --list and --json"],
      [["--as", "github", "--seed", "a"], "takes only --list and --json"],
      [["--as", "github", "--wait", "false"], null],
      [["--as", "github", "--no-list"], null],
    ] as const) {
      expect(Trigger.browsing(args)).toBe(true);
      const result = await command(empty, ["trigger", ...args]);
      if (refusal === null) {
        expect(result.code, result.err).toBe(0);
        expect(result.out).toContain("workflow_run.completed");
      } else {
        expect(result.code).toBe(1);
        expect(result.err).toContain(refusal);
      }
    }
    expect(asked).toBe(0);
    expect(await readdir(empty)).toEqual([]);
    expect(await readdir(base)).toEqual(["empty"]);
  } finally {
    await hosted.stop(true);
    await rm(base, { recursive: true, force: true });
  }
}, 30000);

test("a CI run fails then passes on its rerun, and an unbundled event says how to send it", async () => {
  await using app = await project();
  const { root, run, ok, server, seen } = app;
  await ok(root, "dev", "github", "--to", server.url.href);
  // Listed beside GitHub's other events, as dh trigger --dev lists them.
  const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Listed))(
    await ok(root, "trigger", "github", "--dev"),
  );
  expect(listed.map((e) => e.event)).toContain("workflow_run.completed.rerun");
  const sent = (n: number) => {
    const at = seen.at(n);
    return {
      event: at?.event,
      delivery: at?.delivery,
      body: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(
        at?.body ?? "{}",
      ),
    };
  };
  const ciRun = (n: number) => decodeRun(seen.at(n)?.body ?? "{}").workflow_run;
  await ok(root, "scenario", "github", "ci-rerun");
  const [failure, rerun] = [ciRun(-2), ciRun(-1)];
  for (const each of [sent(-2), sent(-1)])
    expect(each.event).toBe("workflow_run");
  expect(failure).toMatchObject({
    run_attempt: 1,
    conclusion: "failure",
    path: ".github/workflows/ci.yml",
  });
  expect(rerun).toMatchObject({
    id: failure.id,
    run_number: failure.run_number,
    run_attempt: 2,
    conclusion: "success",
  });
  expect(sent(-1).delivery).not.toBe(sent(-2).delivery);
  // The same pair from two triggers that share a seed.
  await ok(root, "trigger", "github", "workflow_run.completed", "--seed", "a");
  await ok(
    root,
    "trigger",
    "github",
    "workflow_run.completed.rerun",
    "--seed",
    "a",
  );
  expect(ciRun(-1).id).toBe(ciRun(-2).id);
  expect(ciRun(-1).id).not.toBe(failure.id);

  // One history: the run was made when its first attempt started, which
  // ended before the rerun started, which ended last.
  const times = (n: number) =>
    decodeTimes(seen.at(n)?.body ?? "{}").workflow_run;
  await ok(root, "scenario", "github", "ci-rerun");
  const [first, second] = [times(-2), times(-1)];
  expect(second.created_at).toBe(first.created_at);
  expect(first.run_started_at).toBe(first.created_at);
  expect(Date.parse(first.updated_at) - Date.parse(first.run_started_at)).toBe(
    252_000,
  );
  expect(Date.parse(second.run_started_at)).toBeGreaterThan(
    Date.parse(first.updated_at),
  );
  expect(
    Date.parse(second.updated_at) - Date.parse(second.run_started_at),
  ).toBe(238_000);

  // An event GitHub sends that is not bundled: what there is, and how to
  // send it.
  const missing = await run(
    root,
    "trigger",
    "github",
    "workflow_job.completed",
  );
  expect(missing.code).toBe(1);
  expect(missing.err).toContain(
    "No github event workflow_job.completed. Built in: ping, push, pull_request.opened, issues.opened, workflow_run.completed, workflow_run.completed.rerun. For another, pass its JSON body with -d @event.json: it is sent with x-github-event: workflow_job and a new x-github-delivery. A file saved as .durablehooks/fixtures/github/workflow_job.completed.json also needs -H 'x-github-event: workflow_job'.",
  );
}, 30000);

/** The parts of a `workflow_run` body that tell its history. */
const decodeTimes = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      workflow_run: Schema.Struct({
        created_at: Schema.String,
        run_started_at: Schema.String,
        updated_at: Schema.String,
      }),
    }),
  ),
);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("a custom GitHub event reaches the handler as GitHub names it, and only a safe name is taken", async () => {
  await using app = await project();
  const { root, run, ok, server, seen } = app;
  await ok(root, "dev", "github", "--to", server.url.href);
  const latest = async () => decode(await ok(root, "inspect", "latest")).id;

  // The reported case: a body and an event GitHub could send, no -H.
  const first = decode(
    await ok(
      root,
      "trigger",
      "--dev",
      "github",
      "workflow_job",
      "-d",
      '{"action":"completed"}',
    ),
  );
  expect(first.ok).toBe(true);
  expect(seen.at(-1)).toMatchObject({
    event: "workflow_job",
    body: '{"action":"completed"}',
  });
  expect(seen.at(-1)?.hub).toStartWith("sha256=");
  const delivery = seen.at(-1)?.delivery ?? "";
  expect(delivery).toMatch(uuid);
  // Its action after a dot is the body's; the delivery is new each time.
  await ok(
    root,
    "trigger",
    "--dev",
    "github",
    "workflow_job.completed",
    "-d",
    '{"action":"completed"}',
    "--repeat",
    "2",
  );
  const repeated = seen.slice(-2);
  expect(repeated.map((r) => r.event)).toEqual([
    "workflow_job",
    "workflow_job",
  ]);
  expect(repeated[0]?.delivery).toMatch(uuid);
  expect(repeated[0]?.delivery).not.toBe(delivery);
  // A repeat and a replay are the same delivery, as GitHub redelivers.
  expect(repeated[1]?.delivery).toBe(repeated[0]?.delivery);
  await ok(root, "replay", "latest");
  expect(seen.at(-1)?.delivery).toBe(repeated[0]?.delivery);
  // Headers given win, whatever their case.
  await ok(
    root,
    "trigger",
    "--dev",
    "github",
    "workflow_job.completed",
    "-d",
    "{}",
    "-H",
    "X-GitHub-Event: check_run",
    "-H",
    "x-github-delivery: 00000000-0000-4000-8000-000000000001",
  );
  expect(seen.at(-1)).toMatchObject({
    event: "check_run",
    delivery: "00000000-0000-4000-8000-000000000001",
  });

  // Never sent, saved or repeated to the terminal: a name with a control
  // character, a name GitHub would not send as its event, a header that
  // would start another.
  const sent = seen.length;
  const saved = await latest();
  for (const args of [
    ["workflow_job\u001b[31m", "-d", "{}"],
    ["workflow_job\nx-evil: 1", "-d", "{}"],
    ["../workflow_job", "-d", "{}"],
    ["push", "-H", "x-github-event: "],
  ]) {
    const refused = await run(root, "trigger", "--dev", "github", ...args);
    expect(refused.code, refused.out).toBe(1);
    expect(refused.out + refused.err).not.toContain("\u001b");
    expect(refused.out + refused.err).not.toContain("x-evil: 1");
  }
  const notGitHub = await run(
    root,
    "trigger",
    "--dev",
    "github",
    "Workflow-Job",
    "-d",
    "{}",
  );
  expect(notGitHub.code).toBe(1);
  expect(notGitHub.err).toContain(
    "Workflow-Job is not a GitHub event name, so dh cannot set x-github-event. Name it as GitHub does, such as workflow_job.completed, or add -H 'x-github-event: <event>'.",
  );
  const split = await run(
    root,
    "trigger",
    "--dev",
    "github",
    "workflow_job",
    "-d",
    "{}",
    "-H",
    "x-github-event: push\r\nx-evil: 1",
  );
  expect(split.code).toBe(1);
  expect(split.err).toContain(
    "-H x-github-event: a header's value cannot hold a line break or another control character.",
  );
  expect(split.err).not.toContain("x-evil: 1");
  expect(seen.length).toBe(sent);
  expect(await latest()).toBe(saved);

  // A captured fixture: masked, named by the person, so its name never
  // becomes the event. Said how to name it, then sent as named.
  await ok(root, "fixtures", "save", first.id, "--name", "ci_failure");
  const folder = join(root, ".durablehooks/fixtures/github");
  const unnamed = await run(root, "trigger", "--dev", "github", "ci_failure");
  expect(unnamed.code).toBe(1);
  expect(unnamed.err).toContain(
    "GitHub names the event in x-github-event, which a project fixture does not keep, and dh does not guess it from the file's name. Add -H 'x-github-event: <event>', such as workflow_job, or name the event and give the file as the body: dh trigger --dev github workflow_job.completed -d @.durablehooks/fixtures/github/ci_failure.json",
  );
  expect(seen.length).toBe(sent);
  expect(await latest()).toBe(saved);
  await ok(
    root,
    "trigger",
    "--dev",
    "github",
    "ci_failure",
    "-H",
    "x-github-event: check_run",
  );
  expect(seen.at(-1)?.event).toBe("check_run");
  expect(seen.at(-1)?.delivery).toMatch(uuid);
  expect(seen.at(-1)?.body).toBe(
    await readFile(join(folder, "ci_failure.json"), "utf8"),
  );
  await ok(
    root,
    "trigger",
    "--dev",
    "github",
    "workflow_job.completed",
    "-d",
    "@.durablehooks/fixtures/github/ci_failure.json",
  );
  expect(seen.at(-1)?.event).toBe("workflow_job");

  // The same through an agent's tools: a named event and its body, then a
  // name with a control character and a capture alone, neither sent.
  const before = seen.length;
  const call = (id: number, name: string, args: object) => ({
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const input =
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
      call(2, "trigger_event", {
        source: "github",
        event: "workflow_job.completed",
        data: '{"action":"completed"}',
      }),
      call(3, "trigger_event", {
        source: "github",
        event: "workflow_job\u001b]0;x\u0007",
        data: "{}",
      }),
      call(4, "trigger_event", { source: "github", event: "ci_failure" }),
      call(5, "get_example", { source: "github", event: "ci_failure" }),
      call(6, "trigger_event", {
        source: "github",
        event: "ci_failure",
        githubEvent: "workflow_run",
      }),
      call(7, "trigger_event", {
        source: "github",
        event: "ci_failure",
        githubEvent: "",
      }),
      call(8, "trigger_event", {
        source: "github",
        event: "push",
        githubEvent: "issues",
      }),
      call(9, "trigger_event", {
        source: "github",
        event: "ci_failure",
        githubEvent: "workflow_run",
        data: "{}",
      }),
    ]
      .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
      .join("\n") + "\n";
  const agent = await app.mcp(root, input);
  expect(agent.code, agent.err).toBe(0);
  const answer = (id: number) =>
    agent.out.split("\n").find((line) => line.includes(`"id":${id},`)) ?? "";
  expect(answer(2)).toContain('"ok":true');
  expect(answer(2)).not.toContain('"isError":true');
  // Refused as parameters, before the tool runs, and not repeated.
  expect(answer(3)).toContain('"error":{"code":-32602');
  expect(answer(3)).toContain("An event name is letters, digits");
  expect(answer(3)).not.toContain("]0;x");
  expect(answer(4)).toContain('"isError":true');
  expect(answer(4)).toContain("does not guess it from the file's name");
  expect(answer(5)).toContain("[redacted]");
  expect(answer(4)).toContain("githubEvent");
  expect(answer(4)).not.toContain("-H");
  expect(answer(6)).toContain('"ok":true');
  expect(answer(7)).toContain('"error":{"code":-32602');
  expect(answer(8)).toContain("only for GitHub project fixtures");
  expect(answer(9)).toContain("without data");
  expect(seen.slice(before).some((s) => s.event === "workflow_run")).toBe(true);
  expect(seen.length).toBe(before + 2);
  expect(
    seen.slice(before).find((s) => s.event === "workflow_job"),
  ).toMatchObject({
    event: "workflow_job",
    body: '{"action":"completed"}',
  });
  expect(seen.at(-1)?.delivery).toMatch(uuid);
}, 60000);

test("a GitHub scenario sends a project fixture with the event its step names, checks every step first, and never takes a file's name as the event", async () => {
  await using app = await project();
  const { root, run, ok, server, seen } = app;
  await ok(root, "dev", "github", "--to", server.url.href);
  const fixtures = join(root, ".durablehooks/fixtures/github");
  const scenarios = join(root, ".durablehooks/scenarios/github");
  await mkdir(fixtures, { recursive: true });
  await mkdir(scenarios, { recursive: true });
  const job = '{"action":"completed","workflow_job":{"name":"qa"}}';
  await writeFile(join(fixtures, "custom-job-qa.json"), job);
  const scenario = (name: string, steps: unknown) =>
    writeFile(join(scenarios, name + ".json"), JSON.stringify(steps));
  const history = async () =>
    (await readdir(join(root, "..", "config"), { recursive: true })).filter(
      (file) => file.endsWith(".json") && file.includes("dev_"),
    ).length;

  await scenario("siblings", [
    "pull_request.opened",
    "issues.opened",
    "pull_request.opened",
  ]);
  await ok(root, "scenario", "github", "siblings");
  const siblings = seen.slice(-3);
  for (const sibling of siblings) {
    expect(sibling.delivery).toMatch(uuid);
    expect(sibling.hub).toStartWith("sha256=");
  }
  expect(new Set(siblings.map((s) => s.delivery)).size).toBe(3);
  expect(siblings[0]?.body).toEqual(siblings[2]?.body);

  // The reported scenario: a bundled event, then a captured fixture by
  // its file's name. Refused before either is sent, saying how to name
  // the event in the step, not with a flag dh scenario does not take.
  await scenario("qa", ["workflow_run.completed", "custom-job-qa"]);
  const before = { sent: seen.length, saved: await history() };
  const refused = await run(root, "scenario", "github", "qa");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain(
    'Step 2 of .durablehooks/scenarios/github/qa.json: custom-job-qa is not a built-in GitHub event, and GitHub names its event in x-github-event, which a project fixture does not keep and dh does not take from its name. Write the step as {"fixture":"custom-job-qa","githubEvent":"<event>"}, such as {"fixture":"custom-job-qa","githubEvent":"workflow_job"}.',
  );
  expect(refused.err).toContain("Nothing was sent.");
  expect(refused.err).not.toContain("-H");
  expect({ sent: seen.length, saved: await history() }).toEqual(before);

  // Named in the step: both sent, in order, as GitHub names them.
  await scenario("qa", [
    "workflow_run.completed",
    { fixture: "custom-job-qa", githubEvent: "workflow_job" },
  ]);
  const rows = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Array(Summary)),
  )(await ok(root, "scenario", "github", "qa"));
  expect(rows.map((row) => [row.event, row.ok])).toEqual([
    ["workflow_run.completed", true],
    ["custom-job-qa", true],
  ]);
  const [ci, qa] = seen.slice(-2);
  expect(ci?.event).toBe("workflow_run");
  expect(qa).toMatchObject({ event: "workflow_job", body: job });
  expect(qa?.delivery).toMatch(uuid);
  expect(qa?.delivery).not.toBe(ci?.delivery);
  expect(qa?.hub).toStartWith("sha256=");
  // A step is not a trigger of its own: no step says to run one again.
  for (const row of rows) {
    expect(row.hint).toBeUndefined();
    expect(row.next).toBeUndefined();
  }

  // Every step is checked first: a bad last step sends none before it.
  const bad: ReadonlyArray<readonly [unknown, string]> = [
    [
      { fixture: "custom-job-qa", githubEvent: "Workflow-Job" },
      "a step is an event name, or",
    ],
    [
      { fixture: "custom-job-qa", githubEvent: "workflow_job", headers: {} },
      "with nothing else",
    ],
    [
      { fixture: "../custom-job-qa", githubEvent: "workflow_job" },
      "a step is an event name, or",
    ],
    [
      { fixture: "push", githubEvent: "workflow_job" },
      'push is a built-in event and carries its own x-github-event. Name it alone: "push".',
    ],
    ["push\u001b[31m", "an event name is letters, digits"],
    [42, "a step is an event name, or"],
  ];
  for (const [last, said] of bad) {
    await scenario("late", ["push", "workflow_run.completed", last]);
    const sent = seen.length;
    const late = await run(root, "scenario", "github", "late");
    expect(late.code, JSON.stringify(last)).toBe(1);
    expect(late.err).toContain(
      "Step 3 of .durablehooks/scenarios/github/late.json: ",
    );
    expect(late.err).toContain(said);
    expect(late.err).not.toContain("\u001b");
    expect(seen.length).toBe(sent);
  }
  expect(await history()).toBe(before.saved + 2);

  // A project file named as a built-in one is not passed over in silence.
  await scenario("ci-rerun", ["push"]);
  const shadowed = await run(root, "scenario", "github", "ci-rerun");
  expect(shadowed.code).toBe(1);
  expect(shadowed.err).toContain(
    ".durablehooks/scenarios/github/ci-rerun.json has a built-in scenario's name, and the built-in one would run instead. Rename the file",
  );
  await rm(join(scenarios, "ci-rerun.json"));
  await writeFile(join(fixtures, "workflow_run.completed.json"), job);
  const fixture = await run(
    root,
    "trigger",
    "--dev",
    "github",
    "workflow_run.completed",
  );
  expect(fixture.code).toBe(1);
  expect(fixture.err).toContain(
    ".durablehooks/fixtures/github/workflow_run.completed.json has a built-in event's name, and the built-in one would be sent instead. Rename the file, then use the new name.",
  );
  expect(seen.length).toBe(before.sent + 2);
}, 60000);

test("githubEvent is only for a GitHub source", async () => {
  await using app = await project();
  const { root, run, ok, server, seen } = app;
  await ok(root, "dev", "analytics", "--to", server.url.href);
  const dir = join(root, ".durablehooks");
  await mkdir(join(dir, "fixtures/analytics"), { recursive: true });
  await mkdir(join(dir, "scenarios/analytics"), { recursive: true });
  await writeFile(join(dir, "fixtures/analytics/signup.json"), "{}");
  await writeFile(
    join(dir, "scenarios/analytics/onboarding.json"),
    JSON.stringify(["signup", { fixture: "signup", githubEvent: "push" }]),
  );
  const refused = await run(root, "scenario", "analytics", "onboarding");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain(
    'Step 2 of .durablehooks/scenarios/analytics/onboarding.json: githubEvent is only for a GitHub source. Name the fixture alone: "signup".',
  );
  expect(seen).toHaveLength(0);
  // Plain names still run as they did.
  await writeFile(
    join(dir, "scenarios/analytics/onboarding.json"),
    JSON.stringify(["signup", "signup"]),
  );
  await ok(root, "scenario", "analytics", "onboarding");
  expect(seen).toHaveLength(2);
}, 30000);

test("pasting each setup export keeps the previous signing keys, including aliases", async () => {
  const base = await mkdtemp(join(tmpdir(), "dh-key-names-"));
  const run = cli(join(base, "config"), "http://127.0.0.1:1");
  const exportsOf = async (...args: string[]) => {
    const { code, out, err } = await run(base, ["dev", ...args]);
    expect(code, err).toBe(0);
    return out.split("\n").filter((line) => line.startsWith("export "));
  };
  try {
    const setup = (source: string) =>
      exportsOf(source, "--as", "stripe", "--to", "localhost:3000/" + source);
    const lines: string[] = [];
    for (const source of [
      "billing",
      "stripe",
      "corp-sales",
      "corp_sales",
      "3",
    ]) {
      const added = await setup(source);
      expect(added).toHaveLength(1);
      lines.push(...added);
    }
    const variables = lines.map((line) => line.split("=")[0]);
    expect(new Set(variables).size).toBe(lines.length);
    for (const name of variables)
      expect(name).toMatch(/^export [A-Z_][A-Z0-9_]*$/);
    expect(await exportsOf()).toEqual(lines);
    expect(await setup("stripe")).toEqual(lines.slice(1, 2));
    expect(await exportsOf()).toEqual(lines);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}, 30000);

test("two sources in one project keep their own handlers, keys and replays", async () => {
  const base = await mkdtemp(join(tmpdir(), "dh-dev-targets-"));
  const root = join(base, "app");
  const nested = join(root, "packages", "api");
  await mkdir(nested, { recursive: true });
  const config = join(base, "config");
  const seen: { path: string; headers: Headers }[] = [];
  const handler = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      seen.push({
        path: new URL(request.url).pathname,
        headers: request.headers,
      });
      return new Response(null, { status: 204 });
    },
  });
  const hostedCalls: string[] = [];
  const hosted = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      hostedCalls.push(new URL(request.url).pathname);
      return new Response("{}", { status: 500 });
    },
  });
  const dh = cli(config, hosted.url.href);
  const ok = async (cwd: string, ...args: string[]) => {
    const r = await dh(cwd, [...args, "--json"]);
    expect(r.code, r.err).toBe(0);
    return r.out;
  };
  const fails = async (cwd: string, ...args: string[]) => {
    const r = await dh(cwd, args);
    expect(r.code, r.out).toBe(1);
    return r.err;
  };
  const address = "localhost:" + handler.port;
  const Targets = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        source: Schema.optional(Schema.String),
        targets: Schema.Array(
          Schema.Struct({
            source: Schema.String,
            to: Schema.String,
            preset: Schema.NullOr(Schema.String),
            signingKeyFile: Schema.NullOr(Schema.String),
            signingKey: Schema.String,
          }),
        ),
      }),
    ),
  );
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Summary));
  const sessionFile = async () => {
    const [folder] = await readdir(join(config, "development"));
    return join(config, "development", folder ?? "", "session.json");
  };
  try {
    // Started together, as two agents would: both targets are kept.
    await Promise.all([
      ok(root, "dev", "stripe", "--to", address + "/stripe"),
      ok(
        root,
        "dev",
        "analytics",
        "--as",
        "standard-webhooks",
        "--to",
        address + "/analytics",
      ),
    ]);
    const both = Targets(await ok(nested, "dev"));
    expect(both.source).toBeUndefined();
    expect(both.targets.map((t) => [t.source, t.signingKey]).sort()).toEqual([
      ["analytics", "ready"],
      ["stripe", "ready"],
    ]);
    const human = (await dh(root, ["dev"])).out;
    expect(human).toContain("export STRIPE_WEBHOOK_SECRET=");
    expect(human).toContain("export DURABLEHOOKS_SIGNING_SECRET=");
    expect(human).toContain("dh dev --stop");

    const stripe = decode(
      await ok(nested, "trigger", "stripe", "invoice.paid", "--dev"),
    );
    expect(seen.at(-1)?.path).toBe("/stripe");
    expect(seen.at(-1)?.headers.get("stripe-signature")).toStartWith("t=");
    // Adding a third target from a subdirectory joins the project.
    await ok(nested, "dev", "books", "--to", address + "/books");
    expect(Targets(await ok(root, "dev")).targets).toHaveLength(3);
    const analytics = decode(
      await ok(root, "trigger", "analytics", "--data", '{"a":1}'),
    );
    expect(seen.at(-1)?.path).toBe("/analytics");
    expect(seen.at(-1)?.headers.get("webhook-signature")).toStartWith("v1,");
    // The first source's delivery still replays after the others were added.
    expect(decode(await ok(root, "replay", stripe.id)).attempts).toHaveLength(
      2,
    );
    expect(seen.at(-1)?.path).toBe("/stripe");
    expect(String(decode(await ok(root, "inspect", "latest")).id)).toBe(
      stripe.id,
    );
    expect(String(decode(await ok(root, "inspect", analytics.id)).source)).toBe(
      "analytics",
    );
    // Without a source, several targets are ambiguous; an unselected source
    // is refused rather than sent through the API.
    expect(await fails(root, "trigger", "--dev", "--data", "{}")).toContain(
      "Choose a source",
    );
    for (const mode of [[], ["--dev"]]) {
      const refused = await fails(
        root,
        "trigger",
        "polar",
        "subscription.active",
        ...mode,
      );
      expect(refused).toContain("No local target for polar");
      expect(refused).toContain("dh dev polar --to");
    }
    // Selecting the same target again changes nothing.
    await ok(root, "dev", "stripe", "--to", address + "/stripe");
    expect(decode(await ok(root, "replay", stripe.id)).attempts).toHaveLength(
      3,
    );
    // A changed path, or a changed signing scheme, never receives a replay.
    const before = seen.length;
    expect(
      (await dh(root, ["dev", "stripe", "--to", address + "/v2"])).out,
    ).toContain("Replaced stripe");
    const movedPath = await fails(root, "replay", stripe.id);
    expect(movedPath).toContain("now goes to " + address + "/v2");
    expect(movedPath).toContain("dh dev stripe --to " + address + "/stripe");
    await ok(root, "dev", "analytics", "--to", address + "/analytics");
    const movedScheme = await fails(root, "replay", analytics.id);
    expect(movedScheme).toContain("unsigned");
    expect(movedScheme).toContain(
      "dh dev analytics --as standard-webhooks --to " + address + "/analytics",
    );
    expect(seen).toHaveLength(before);

    // Stopping one source leaves the others; one left is the original shape.
    expect(await ok(nested, "dev", "books", "--stop")).toContain("remaining");
    expect(await fails(root, "dev", "books", "--stop")).toContain(
      "No local target for books",
    );
    await ok(root, "dev", "analytics", "--stop");
    expect(JSON.parse(await readFile(await sessionFile(), "utf8"))).toEqual({
      source: "stripe",
      to: "http://" + address + "/v2",
      preset: "stripe",
    });
    const single = Targets(await ok(root, "dev"));
    expect(single.source).toBe("stripe");
    expect(single.targets).toHaveLength(1);

    // A session written by an earlier dh still works, and still replays.
    await writeFile(
      await sessionFile(),
      JSON.stringify({
        source: "stripe",
        to: "http://" + address + "/stripe",
        preset: "stripe",
      }),
    );
    expect(decode(await ok(root, "replay", stripe.id)).attempts).toHaveLength(
      4,
    );
    await ok(root, "dev", "analytics", "--to", address + "/analytics");
    expect(Targets(await ok(root, "dev")).targets).toHaveLength(2);

    // A damaged key is reported for its own target, without its contents.
    const key = both.targets.find((t) => t.source === "stripe")?.signingKeyFile;
    await writeFile(key ?? "", "private-damaged-key-material");
    const damaged = await dh(root, ["dev"]);
    expect(damaged.code).toBe(1);
    expect(damaged.out).toContain("Needs attention · stripe");
    expect(damaged.out).toContain("Ready · analytics");
    expect(damaged.out + damaged.err).not.toContain("private-damaged");

    // A damaged session stops every command that would send, never falls
    // back to the API, and dh dev --stop clears it.
    await writeFile(await sessionFile(), "{not json");
    expect(await fails(root, "dev")).toContain("dh dev --stop");
    expect(await fails(root, "trigger", "stripe", "invoice.paid")).toContain(
      "unreadable",
    );
    expect(await fails(root, "dev", "stripe", "--stop")).toContain(
      "dh dev --stop",
    );
    expect(
      await fails(root, "dev", "books", "--to", address + "/books"),
    ).toContain("dh dev --stop");
    await ok(nested, "dev", "--stop");
    expect(await fails(root, "dev")).toContain("Run dh dev");
    expect(hostedCalls).toEqual([]);
  } finally {
    await handler.stop(true);
    await hosted.stop(true);
    await rm(base, { recursive: true, force: true });
  }
}, 60000);

test("the local MCP server lists and sends to each selected target", async () => {
  const base = await mkdtemp(join(tmpdir(), "dh-dev-mcp-"));
  const root = join(base, "app");
  await mkdir(root);
  const paths: string[] = [];
  const handler = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname);
      return new Response("private response", { status: 200 });
    },
  });
  const dh = cli(join(base, "config"), "http://127.0.0.1:1");
  const address = "localhost:" + handler.port;
  try {
    for (const [source, path] of [
      ["stripe", "/stripe"],
      ["analytics", "/analytics"],
    ] as const)
      expect(
        (await dh(root, ["dev", source, "--to", address + path])).code,
      ).toBe(0);
    const call = (id: number, name: string, args: object = {}) => ({
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    // A server answers calls concurrently: each session only relies on
    // what earlier sessions finished.
    const session = async (calls: ReadonlyArray<object>) => {
      const input =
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
      const result = await dh(root, ["mcp", "--dev"], input);
      expect(result.code, result.err).toBe(0);
      expect(result.out).not.toContain("private response");
      return new Map(
        result.out
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { id: number; result: unknown })
          .map((reply) => [reply.id, JSON.stringify(reply.result)]),
      );
    };
    const sent = await session([
      call(2, "list_targets"),
      call(3, "trigger_event", { source: "stripe", event: "invoice.paid" }),
      call(4, "trigger_event", { source: "analytics", data: "{}" }),
      call(5, "trigger_event", { source: "polar", data: "{}" }),
    ]);
    expect(sent.get(2)).toContain("analytics");
    expect(sent.get(2)).toContain(address + "/stripe");
    expect(sent.get(2)).toContain("signingKeyFile");
    expect(sent.get(3)).toContain('\\"status\\":200');
    expect(sent.get(5)).toContain("No local target for polar");
    expect([...paths].sort()).toEqual(["/analytics", "/stripe"]);
    const analytics = /dev_[0-9a-f-]{36}/.exec(sent.get(4) ?? "")?.[0];
    expect(analytics).toBeDefined();
    const read = await session([
      call(6, "get_delivery", { id: analytics }),
      call(7, "replay_delivery", { id: analytics }),
    ]);
    expect(read.get(6)).toContain("analytics");
    expect(read.get(7)).toContain('\\"status\\":200');
    expect(paths).toHaveLength(3);
    expect(paths.at(-1)).toBe("/analytics");
  } finally {
    await handler.stop(true);
    await rm(base, { recursive: true, force: true });
  }
}, 30000);
