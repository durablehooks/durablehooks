/** Exercise the CLI across process boundaries, including concurrent replay
 * and worktree changes between attempts. All traffic stays on loopback. */
import { expect, test } from "bun:test";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  symlink,
  utimes,
  readdir,
} from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { Effect, Schema } from "effect";
import * as HistoryLock from "../src/HistoryLock.ts";
import { Summary } from "../src/Development.ts";

const summary = Schema.decodeUnknownSync(Schema.fromJsonString(Summary));
const fixture = async (
  response: (req: Request, index: number) => Response | Promise<Response>,
) => {
  const root = await mkdtemp(join(tmpdir(), "dh-sandbox-"));
  const seen: Headers[] = [];
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push(new Headers(req.headers));
      return response(req, seen.length);
    },
  });
  const to = listener.url.origin + "/handler";
  const spawn = (args: ReadonlyArray<string>, json: boolean, input?: string) =>
    Bun.spawn(
      [
        process.execPath,
        resolve(import.meta.dir, "../src/main.ts"),
        ...args,
        ...(json ? ["--json"] : []),
      ],
      {
        cwd: root,
        env: {
          PATH: process.env["PATH"] ?? "",
          HTTP_PROXY: "http://127.0.0.1:1",
          ALL_PROXY: "http://127.0.0.1:1",
          NO_PROXY: "",
          DURABLEHOOKS_CONFIG_DIR: join(root, "private"),
          DURABLEHOOKS_HOSTED_API_URL: "http://127.0.0.1:1",
          DURABLEHOOKS_NO_UPDATE_CHECK: "1",
        },
        stdin: input === undefined ? "ignore" : Buffer.from(input),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
  const start = (...args: string[]) => spawn(args, true);
  const outcome = async (child: ReturnType<typeof start>) => {
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, out, err };
  };
  const run = (...args: string[]) => outcome(start(...args));
  /** As a person reads it, without --json. */
  const human = (...args: string[]) => outcome(spawn(args, false));
  /** As an agent reads it, from the `dh mcp --dev` tool `get_delivery`. */
  const tool = async (id: string) => {
    const input = [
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
      {
        id: 2,
        method: "tools/call",
        params: { name: "get_delivery", arguments: { id } },
      },
    ]
      .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
      .join("\n");
    const result = await outcome(spawn(["mcp", "--dev"], false, input + "\n"));
    expect(result.code, result.err).toBe(0);
    const reply = result.out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result: unknown })
      .find((line) => line.id === 2);
    return JSON.stringify(reply?.result ?? null);
  };
  const setup = async (source: string) => {
    const result = await run("dev", source, "--to", to);
    expect(result.code, result.err).toBe(0);
    return Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({ signingKeyFile: Schema.NullOr(Schema.String) }),
      ),
    )(result.out).signingKeyFile;
  };
  return {
    root,
    start,
    run,
    human,
    tool,
    setup,
    to,
    seen,
    async [Symbol.asyncDispose]() {
      await listener.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
};

test("an unsigned GitLab test drops a supplied token and keeps ordinary headers", async () => {
  await using app = await fixture(
    (req) =>
      new Response(null, {
        status: req.headers.has("x-gitlab-token") ? 200 : 401,
      }),
  );
  await app.setup("gitlab");
  const sent = await app.run(
    "trigger",
    "--dev",
    "--data",
    "{}",
    "--fault",
    "unsigned",
    "-H",
    "X-Gitlab-Token: test",
    "-H",
    "x-project: sample",
  );
  expect(sent.code, sent.err).toBe(0);
  expect(app.seen[0]?.get("x-project")).toBe("sample");
  expect(app.seen[0]?.has("x-gitlab-token")).toBe(false);
});
test("a fault passes only when the handler rejects it, and says what that proves", async () => {
  // A Stripe handler that checks the signature on the raw body, and can be
  // told to answer something else for the next request.
  let key = "";
  let next: number | undefined;
  await using app = await fixture(async (req) => {
    const body = await req.text();
    const header = req.headers.get("stripe-signature") ?? "";
    const time = /t=(\d+)/.exec(header)?.[1];
    const fresh = Math.abs(Date.now() / 1000 - Number(time)) <= 300;
    const valid =
      fresh &&
      header ===
        "t=" +
          time +
          ",v1=" +
          createHmac("sha256", key)
            .update(time + "." + body)
            .digest("hex");
    const status = next ?? (valid ? 204 : 401);
    next = undefined;
    return new Response("private response", { status });
  });
  const file = await app.setup("stripe");
  if (!file) throw new Error("No key");
  key = await readFile(file, "utf8");
  const trigger = (...args: string[]) =>
    app.run("trigger", "stripe", "invoice.paid", "--dev", ...args);

  const control = await trigger();
  expect(control.code, control.err).toBe(0);
  expect(summary(control.out).fault).toBeUndefined();
  expect(summary(control.out).note).toBeUndefined();

  for (const fault of Fault.literals) {
    const rejected = await trigger("--fault", fault);
    expect(rejected.code, rejected.err).toBe(0);
    const result = summary(rejected.out);
    expect(result.ok).toBe(true);
    expect(result.fault).toBe(fault);
    expect(result.attempts.map((a) => a.status)).toEqual([401]);
    expect(result.note).toContain("only --fault removed");
  }
  const replayed = await app.run("replay", "latest");
  expect(replayed.code, replayed.err).toBe(0);
  expect(summary(replayed.out).attempts.map((a) => a.status)).toEqual([
    401, 401,
  ]);

  const read = await app.human(
    "trigger",
    "stripe",
    "invoice.paid",
    "--dev",
    "--fault",
    "tampered",
  );
  expect(read.code, read.err).toBe(0);
  expect(read.out).toContain("401");
  expect(read.out).toContain("Fault");
  expect(read.out).toContain("tampered");
  expect(read.out).toContain("only --fault removed");

  for (const status of [200, 302, 404, 405, 429, 500]) {
    next = status;
    const wrong = await trigger("--fault", "tampered");
    expect(wrong.code, String(status)).toBe(1);
    const result = summary(wrong.out);
    expect(result.ok).toBe(false);
    expect(result.attempts.map((a) => a.status)).toEqual([status]);
    expect(result.note).toContain(String(status));
  }
  next = 500;
  const repeated = await trigger("--fault", "tampered", "--repeat", "2");
  expect(repeated.code).toBe(1);
  expect(summary(repeated.out).attempts.map((a) => a.status)).toEqual([
    500, 401,
  ]);
  expect(summary(repeated.out).note).toContain("500");
  expect(app.seen).toHaveLength(15);
  for (const output of [control, repeated]) {
    expect(output.out + output.err).not.toContain("private response");
    expect(output.out + output.err).not.toContain(key);
  }
}, 30000);
test("a fault on its own body, headers and seed never offers a rebuilt trigger as its control", async () => {
  // A handler whose route header picks the branch under test: that branch
  // checks the signature and its dependency is down, and any other request
  // takes a branch that accepts it.
  let key = "";
  await using app = await fixture(async (req) => {
    const body = await req.text();
    if (req.headers.get("x-local-route") !== "branch-under-test")
      return new Response(null, { status: 204 });
    const header = req.headers.get("stripe-signature") ?? "";
    const time = /t=(\d+)/.exec(header)?.[1];
    const mac = createHmac("sha256", key)
      .update(time + "." + body)
      .digest("hex");
    return new Response(null, {
      status: header === "t=" + time + ",v1=" + mac ? 503 : 401,
    });
  });
  const file = await app.setup("stripe");
  if (!file) throw new Error("No key");
  key = await readFile(file, "utf8");
  const values = ["evt_synthetic_marker", "branch-under-test", "seed-marker"];
  const input = [
    "trigger",
    "stripe",
    "invoice.paid",
    "--dev",
    "--data",
    '{"id":"evt_synthetic_marker","type":"invoice.paid"}',
    "-H",
    "x-local-route: branch-under-test",
    "--seed",
    "seed-marker",
  ];

  const faulted = await app.run(...input, "--fault", "wrong-secret");
  expect(faulted.code, faulted.err).toBe(0);
  const result = summary(faulted.out);
  expect(result.attempts.map((a) => a.status)).toEqual([401]);
  // Nothing is sent on its own: only the faulted request reached it.
  expect(app.seen).toHaveLength(1);
  // `dh trigger stripe invoice.paid --dev` would take the accepting branch
  // and look like a matching control, so no command is offered as one.
  expect(result.next).toBeUndefined();
  expect(result.note).toContain("same body, headers and seed");
  expect(result.note).toContain("only --fault removed");
  const [read, heard] = await Promise.all([
    app.run("inspect", result.id),
    app.human("inspect", result.id),
  ]);
  expect(summary(read.out).next).toBeUndefined();
  expect(heard.out).not.toContain("Next:");
  for (const output of [faulted, read, heard]) {
    expect(output.out).not.toContain("dh trigger");
    for (const value of values)
      expect(output.out + output.err).not.toContain(value);
  }
  // The real control, the same input without the fault, shows the failure.
  const control = await app.run(...input);
  expect(control.code).toBe(1);
  expect(summary(control.out).attempts.map((a) => a.status)).toEqual([503]);

  // The reverse: a pass on its own seed is not followed by a fault test of
  // another input, but by the fault added to the same one.
  const seeded = await app.run(
    "trigger",
    "stripe",
    "invoice.paid",
    "--dev",
    "--seed",
    "seed-marker",
  );
  expect(seeded.code, seeded.err).toBe(0);
  const pass = summary(seeded.out);
  expect(pass.next).toBeUndefined();
  expect(pass.hint).toContain("--fault tampered");
  expect(pass.hint).not.toContain("dh trigger");
  expect(seeded.out).not.toContain("seed-marker");
  // A plain trigger is rebuilt the same way, so it keeps its next test.
  const plain = summary(
    (await app.run("trigger", "stripe", "invoice.paid", "--dev")).out,
  );
  expect(plain.next).toBe(
    "dh trigger stripe invoice.paid --dev --fault tampered",
  );
  expect(app.seen).toHaveLength(4);
}, 30000);
test("a tampered request that dh 0.0.3 saved as a pass because it got a 204 reads as accepted", async () => {
  await using app = await fixture(() => new Response(null, { status: 401 }));
  const dir = dirname((await app.setup("stripe")) ?? "");
  const sent = summary(
    (
      await app.run(
        "trigger",
        "stripe",
        "invoice.paid",
        "--dev",
        "--fault",
        "tampered",
      )
    ).out,
  );
  // dh 0.0.3 passed any 2xx and kept no header names.
  const file = join(dir, sent.id + ".json");
  const saved = JSON.parse(await readFile(file, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(
    file,
    JSON.stringify({
      ...saved,
      ok: true,
      attempts: [
        {
          at: "2026-12-01T00:00:00.000Z",
          status: 204,
          durationMs: 3,
          error: null,
        },
      ],
    }),
  );
  const [read, heard] = await Promise.all([
    app.run("inspect", sent.id),
    app.human("inspect", sent.id),
  ]);
  const legacy = summary(read.out);
  expect(legacy.ok).toBe(false);
  expect(legacy.note).toContain("Accepted (204)");
  // The handler accepted it, so it may already have acted: a replay is
  // not offered, though it can still be run.
  expect(legacy.next).toBeUndefined();
  expect(legacy.hint).toContain("may already have acted");
  expect(heard.out).toContain("Accepted (204)");
  expect(heard.out).not.toContain("as expected");
  expect(heard.out).not.toContain("dh replay");
  // A replay the handler now rejects is the current result.
  const replayed = await app.run("replay", sent.id);
  expect(replayed.code, replayed.err).toBe(0);
  const now = summary(replayed.out);
  expect(now.ok).toBe(true);
  expect(now.attempts.map((a) => a.status)).toEqual([204, 401]);
  expect(now.note).toContain("Rejected (401)");
});
test("a failed test is never followed by a replay once the handler accepted any attempt on it", async () => {
  // A handler that never verifies, answering the next status it is given.
  const statuses: number[] = [];
  await using app = await fixture(
    () => new Response("private response", { status: statuses.shift() ?? 204 }),
  );
  await app.setup("stripe");
  const reads = async (id: string) => {
    const [read, heard, agent] = await Promise.all([
      app.run("inspect", id),
      app.human("inspect", id),
      app.tool(id),
    ]);
    expect(read.code, read.err).toBe(0);
    expect(heard.code, heard.err).toBe(0);
    for (const output of [read.out, heard.out, agent]) {
      expect(output).not.toContain("dh replay");
      expect(output).toContain("may already have acted");
      expect(output).not.toContain("private response");
    }
    return summary(read.out);
  };

  // A wrong secret accepted with 204 fails, and says to fix verification.
  const accepted = await app.human(
    "trigger",
    "stripe",
    "invoice.paid",
    "--dev",
    "--fault",
    "wrong-secret",
  );
  expect(accepted.code).toBe(1);
  expect(accepted.out).toContain("Accepted (204)");
  expect(accepted.out).toContain("Verify the signature");
  expect(accepted.out).not.toContain("dh replay");
  const id = /dev_[0-9a-f-]{36}/.exec(accepted.out)?.[0] ?? "";
  expect((await reads(id)).ok).toBe(false);

  // A repeat whose first copy failed and second was accepted.
  statuses.push(503, 204);
  const repeated = await app.run(
    "trigger",
    "stripe",
    "invoice.paid",
    "--dev",
    "--repeat",
    "2",
  );
  expect(repeated.code).toBe(1);
  expect(summary(repeated.out).next).toBeUndefined();
  const failed = await reads(summary(repeated.out).id);
  expect(failed.attempts.map((a) => a.status)).toEqual([503, 204]);
  expect(failed.hint).toContain("not be ready");

  // A pass in old history, then an explicit replay that failed.
  const passed = summary(
    (await app.run("trigger", "stripe", "invoice.paid", "--dev")).out,
  );
  statuses.push(500);
  const replayed = await app.run("replay", passed.id);
  expect(replayed.code).toBe(1);
  expect(summary(replayed.out).next).toBeUndefined();
  expect((await reads(passed.id)).hint).toContain("logs");
  expect(app.seen).toHaveLength(5);
}, 30000);
const unavailable = () =>
  fixture(
    () =>
      new Response("private response", {
        status: 503,
        headers: { "content-type": "text/plain" },
      }),
  );
test("a 503 is explained once, with the next command and sent header names, never values or the answer", async () => {
  await using app = await unavailable();
  await app.setup("stripe");
  const sent = await app.human("trigger", "stripe", "invoice.paid", "--dev");
  expect(sent.code).toBe(1);
  const id = /dev_[0-9a-f-]{36}/.exec(sent.out)?.[0] ?? "";
  expect(sent.out).toContain("not be ready");
  // The handler may already have acted. A replay runs it again and shows
  // only its own answer, so reading the answer is never the next step.
  expect(sent.out.split("\n")).toContain("Next: dh replay " + id);
  expect(sent.out).not.toContain("--response");
  expect(sent.out).toContain("Sent headers: ");
  expect(sent.out).toContain("stripe-signature");
  const signature = app.seen[0]?.get("stripe-signature") ?? "";
  expect(signature).not.toBe("");
  // Both reads only open the saved history, so they can run together.
  const [inspected, read] = await Promise.all([
    app.human("inspect", id),
    app.run("inspect", id),
  ]);
  // Inspect never tells a person to run the inspect they just ran.
  expect(inspected.code, inspected.err).toBe(0);
  expect(inspected.out).not.toContain("dh inspect");
  expect(inspected.out.split("\n")).toContain("Next: dh replay " + id);
  expect(inspected.out).not.toContain("--response");
  expect(read.code, read.err).toBe(0);
  const json = summary(read.out);
  expect(json.hint).toContain("not be ready");
  expect(json.next).toBe("dh replay " + id);
  expect(json.attempts[0]?.sentHeaders).toContain("stripe-signature");
  for (const output of [sent, inspected, read]) {
    expect(output.out + output.err).not.toContain(signature);
    expect(output.out + output.err).not.toContain("private response");
  }
  expect(app.seen).toHaveLength(1);
});
test("the answer is shown only on a terminal, and asking elsewhere is refused before the handler is called again", async () => {
  await using app = await unavailable();
  await app.setup("stripe");
  const sent = await app.run("trigger", "stripe", "invoice.paid", "--dev");
  expect(sent.code).toBe(1);
  const id = summary(sent.out).id;
  // Each is refused before it reads history or sends, so they can run together.
  const [piped, scripted, hosted] = await Promise.all([
    app.human("replay", id, "--response"),
    app.run("replay", id, "--response"),
    app.human("trigger", "stripe", "invoice.paid", "--hosted", "--response"),
  ]);
  expect(piped.code).toBe(1);
  expect(piped.err).toContain("terminal");
  expect(scripted.code).toBe(1);
  expect(scripted.out + scripted.err).toContain("--json");
  expect(hosted.code).toBe(1);
  expect(hosted.err).toContain("--dev");
  expect(app.seen).toHaveLength(1);
  for (const output of [sent, piped, scripted, hosted])
    expect(output.out + output.err).not.toContain("private response");
});
test("a fault with no response is not a pass", async () => {
  await using app = await fixture(() => new Response());
  await app.setup("polar");
  await app.run("dev", "polar", "--to", "http://127.0.0.1:1/handler");
  const refused = await app.run(
    "trigger",
    "--dev",
    "--data",
    "{}",
    "--fault",
    "tampered",
  );
  expect(refused.code).toBe(1);
  const result = summary(refused.out);
  expect(result.ok).toBe(false);
  expect(result.attempts[0]?.status).toBeNull();
  expect(result.note).toContain("No response");
});
test("a failed copy fails the batch, and replay starts a new result", async () => {
  await using app = await fixture(
    (_, n) => new Response(null, { status: n === 1 ? 503 : 204 }),
  );
  await app.setup("polar");
  const sent = await app.run(
    "trigger",
    "--dev",
    "--data",
    "{}",
    "--repeat",
    "2",
  );
  expect(sent.code).toBe(1);
  const failed = summary(sent.out);
  expect(failed.ok).toBe(false);
  // The copy that failed explains the batch, not the 204 after it. That
  // 204 may already have acted, so a replay is not offered.
  expect(failed.hint).toContain("not be ready");
  expect(failed.hint).toContain("Attempt 2 was accepted with 204");
  expect(failed.next).toBeUndefined();
  expect(app.seen[0]?.get("webhook-id")).toBeTruthy();
  expect(app.seen[0]?.get("webhook-id")).toBe(app.seen[1]?.get("webhook-id"));
  expect(sent.err).toContain(app.to);
  const replay = await app.run("replay", "latest");
  expect(replay.code, replay.err).toBe(0);
  expect(replay.err).toContain(app.to);
  const replayed = summary(replay.out);
  expect(replayed.attempts.map((a) => a.status)).toEqual([503, 204, 204]);
  // The replay that passed is the result: the earlier 503 is not explained.
  expect(replayed.hint ?? "").not.toContain("not be ready");
  expect(replayed.next ?? "").not.toContain("dh replay");
});
test("equivalent handler URLs reuse history but another path cannot replay it", async () => {
  await using app = await fixture(() => new Response());
  await app.setup("demo");
  await app.run("trigger", "--dev", "--data", "{}");
  await app.run(
    "dev",
    "demo",
    "--to",
    app.to.replace("/handler", "/a/../handler"),
  );
  expect((await app.run("inspect", "latest")).code).toBe(0);
  await app.run("dev", "demo", "--to", app.to + "/another");
  expect((await app.run("replay", "latest")).code).toBe(1);
});
test("a truncated key cannot be used or replaced silently", async () => {
  await using app = await fixture(() => new Response());
  const file = await app.setup("stripe");
  if (!file) throw new Error("No key");
  await writeFile(file, "whsec_abc");
  expect((await app.run("dev", "stripe", "--to", app.to)).code).toBe(1);
  expect((await app.run("dev")).code).toBe(1);
  expect((await app.run("trigger", "--dev", "--data", "{}")).code).toBe(1);
  expect(await readFile(file, "utf8")).toBe("whsec_abc");
  expect(app.seen).toHaveLength(0);
});
test("check every scenario fixture before the first POST and skip non-files in discovery", async () => {
  await using app = await fixture(() => new Response());
  await app.setup("demo");
  const dir = join(app.root, ".durablehooks/fixtures/demo");
  const file = join(app.root, ".durablehooks/scenarios/demo/run.json");
  await mkdir(dir, { recursive: true });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(join(dir, "good.json"), "{}");
  await mkdir(join(dir, "directory.json"));
  await symlink(join(dir, "good.json"), join(dir, "symlink.json"));
  await writeFile(file, '["good","missing"]');
  expect((await app.run("scenario", "demo", "run")).code).toBe(1);
  expect(app.seen).toHaveLength(0);
  const list = await app.run("events", "demo");
  expect(list.out).not.toContain("directory");
  expect(list.out).not.toContain("symlink");
});
test("two overlapping replays keep both results", async () => {
  const both = Promise.withResolvers<void>();
  await using app = await fixture(async (_, n) => {
    if (n === 3) both.resolve();
    if (n === 2) await both.promise;
    return new Response(null, { status: 200 + n });
  });
  await app.setup("demo");
  const id = summary(
    (await app.run("trigger", "--dev", "--data", "{}")).out,
  ).id;
  const results = await Promise.all([
    app.run("replay", id),
    app.run("replay", id),
  ]);
  expect(results.map((r) => r.code)).toEqual([0, 0]);
  expect(
    summary((await app.run("inspect", id)).out)
      .attempts.map((a) => a.status)
      .sort(),
  ).toEqual([201, 202, 203]);
}, 15000);

test("a later signing failure preserves the completed scenario delivery", async () => {
  let file: string | null = null;
  await using app = await fixture(async () => {
    if (file) await rm(file);
    return new Response(null, { status: 204 });
  });
  file = await app.setup("polar");
  const result = await app.run("scenario", "polar", "subscription-lifecycle");
  expect(result.code).toBe(1);
  expect(result.err).toContain(app.to);
  const rows = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Array(Summary)),
  )(result.out);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.attempts[0]?.status).toBe(204);
  expect(app.seen).toHaveLength(1);
});

test("two replays retain both results while other sends cross the history limit", async () => {
  const received = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await using app = await fixture(async (_, n) => {
    if (n === 2) {
      received.resolve();
      await finish.promise;
    }
    return new Response(null, { status: 200 + n });
  });
  const dir = dirname((await app.setup("polar")) ?? "");
  const send = () => app.run("trigger", "--dev", "--data", "{}");
  const first = summary((await send()).out);
  const file = join(dir, first.id + ".json");
  // Put this delivery at the retention boundary without sending 99 requests.
  await utimes(file, 1, 1);
  const raw = await readFile(file, "utf8");
  for (let i = 0; i < 99; i++) {
    const id = "dev_" + randomUUID();
    await writeFile(join(dir, id + ".json"), raw.replace(first.id, id));
  }
  const replay = app.run("replay", first.id);
  await received.promise;
  try {
    const fast = await app.run("replay", first.id);
    expect(fast.code, fast.err).toBe(0);
    expect(summary(fast.out).attempts.map((a) => a.status)).toEqual([201, 203]);
    // Make the freshly saved attempt oldest again, as if a burst arrived.
    await utimes(file, 1, 1);
    expect((await send()).code).toBe(0);
    const retained = await app.run("inspect", first.id);
    expect(retained.code, retained.err).toBe(0);
    expect(summary(retained.out).attempts).toEqual(summary(fast.out).attempts);
  } finally {
    finish.resolve();
  }
  const result = await replay;
  expect(result.code, result.err).toBe(0);
  expect(summary(result.out).attempts.map((a) => a.status)).toEqual([
    201, 203, 202,
  ]);
  const saved = await app.run("inspect", first.id);
  expect(summary(saved.out).attempts).toEqual(summary(result.out).attempts);
  expect(
    (await readdir(dir)).filter(
      (name) => name.startsWith("dev_") && name.endsWith(".json"),
    ),
  ).toHaveLength(100);
  // No live operation remains. Retention must be able to evict it again.
  await utimes(file, 1, 1);
  expect((await send()).code).toBe(0);
  expect(await readdir(dir)).not.toContain(first.id + ".json");
}, 15000);

test("replay records its result after a writer dies holding the history lock", async () => {
  await using app = await fixture(() => new Response(null, { status: 204 }));
  const dir = dirname((await app.setup("polar")) ?? "");
  const sent = await app.run("trigger", "--dev", "--data", "{}");
  const id = summary(sent.out).id;
  // Abandon a real lock without its finalizer, just as an abrupt exit would.
  const writer = Bun.spawn(
    [
      process.execPath,
      "-e",
      'import { Effect } from "effect"; import { acquire } from "./src/HistoryLock.ts"; await Effect.runPromise(acquire(process.argv[1]));',
      dir,
    ],
    { cwd: resolve(import.meta.dir, ".."), stderr: "pipe" },
  );
  expect(await writer.exited, await new Response(writer.stderr).text()).toBe(0);
  expect(await readdir(dir)).toContain("history.lock");
  const replay = await app.run("replay", id);
  expect(replay.code, replay.err).toBe(0);
  expect(await readdir(dir)).not.toContain("history.lock");
  expect(summary(replay.out).attempts.map((a) => a.status)).toEqual([204, 204]);
  expect(app.seen).toHaveLength(2);
}, 15000);

test("a long-lived owner retries cleanup after its marker becomes removable", async () => {
  await using app = await fixture(() => new Response());
  const lock = join(app.root, "history.lock");
  const release = await Effect.runPromise(HistoryLock.acquire(app.root));
  const [owner] = await readdir(lock);
  if (!owner) throw new Error("Expected an owner marker");
  const blocker = join(lock, owner, "busy");
  await mkdir(blocker);
  await Effect.runPromise(release);
  expect(await readdir(lock)).toContain(owner);
  await expect(
    Effect.runPromise(HistoryLock.retryCleanup(app.root)),
  ).rejects.toThrow("cleanup is blocked");
  await rm(blocker, { recursive: true });
  const again = await Effect.runPromise(HistoryLock.acquire(app.root));
  await Effect.runPromise(again);
  expect(await readdir(app.root)).not.toContain("history.lock");
});

test("interrupted sends and replays leave distinct unconfirmed attempts", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  await using app = await fixture(async (_, n) => {
    if (n <= 2) {
      (n === 1 ? first : second).resolve();
      await reply.promise;
    }
    return new Response(null, { status: 204 });
  });
  await app.setup("demo");
  const interrupt = async (received: Promise<void>, ...args: string[]) => {
    const child = app.start(...args);
    await Promise.race([
      received,
      child.exited.then(() => {
        throw new Error("CLI exited before sending");
      }),
    ]);
    child.kill("SIGKILL");
    await child.exited;
    const record = await app.run("inspect", "latest");
    expect(record.code, record.err).toBe(0);
    return summary(record.out);
  };
  try {
    const sent = await interrupt(
      first.promise,
      "trigger",
      "--dev",
      "--data",
      "{}",
    );
    expect(sent.ok).toBe(false);
    expect(sent.unconfirmed).toHaveLength(1);
    const again = await interrupt(second.promise, "replay", sent.id);
    expect(again.unconfirmed).toHaveLength(2);
    expect(again.attempts).toHaveLength(0);
    const done = await app.run("replay", sent.id);
    expect(done.code, done.err).toBe(0);
    expect(summary(done.out).unconfirmed).toEqual(again.unconfirmed);
    expect(summary(done.out).attempts.map((a) => a.status)).toEqual([204]);
  } finally {
    reply.resolve();
  }
}, 15000);
