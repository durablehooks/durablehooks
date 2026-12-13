/** A masked fixture, from `dh fixtures capture` to a local send, as a person
 * and an agent see it: `dh` as a process against a stand-in API and a
 * loopback handler. The capture says how the original was checked without
 * repeating anything the sender chose, and a local result says when its
 * body still has placeholders, since a 2xx then only shows receipt. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RequestDetail, RequestVerification } from "@durablehooks/api/Verdicts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as Check from "@durablehooks/signatures/domain/Check";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { DateTime, Schema } from "effect";
import { Summary } from "../src/Development.ts";

const environment = "env_01M8F9MCJBW473FFFN7ETJA5S0";
const ids = {
  stripe: "req_01M8F9MCJBW473FFFN7ETJA5S1",
  hmac: "req_01M8F9MCJBW473FFFN7ETJA5S2",
  unchecked: "req_01M8F9MCJBW473FFFN7ETJA5S3",
  github: "req_01M8F9MCJBW473FFFN7ETJA5S4",
  unknown: "req_01M8F9MCJBW473FFFN7ETJA5S5",
} as const;
/** What the sender chose: none of it may reach output. */
const secrets = [
  "evt_SENDER_ID",
  "invoice.payment_failed",
  "cus_PRIVATE",
  "987654321",
  "SIGNATURE_VALUE",
  "sender-header",
  "future-preset",
];
const body = JSON.stringify({
  id: "evt_SENDER_ID",
  type: "invoice.payment_failed",
  livemode: false,
  data: {
    object: { recurring: null, amount: 987654321, customer: "cus_PRIVATE" },
  },
});
const verdict = (scheme: string) =>
  new RequestVerification({
    status: "verified",
    mode: "enforce",
    reason: null,
    scheme,
    check: Check.verified(
      [],
      new KeyLabel({ lastFour: "9f2c", standing: "current" }),
    ),
  });
const detail = (
  id: string,
  source: string,
  verification: RequestVerification | null,
) =>
  Schema.encodeSync(Schema.toCodecJson(RequestDetail))(
    new RequestDetail({
      id: RequestId.make(id),
      environmentId: EnvironmentId.make(environment),
      receivedAt: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
      method: "POST",
      path: "/" + source,
      query: "",
      source,
      headers: {
        "stripe-signature": "t=1,v1=SIGNATURE_VALUE",
        "x-sender-header": "sender-header",
        "content-type": "application/json",
      },
      body: new TextEncoder().encode(body),
      verification,
      test: false,
      eventType: "invoice.payment_failed",
    }),
  );
const requests: Record<string, unknown> = {
  [ids.stripe]: detail(ids.stripe, "billing", verdict("stripe")),
  [ids.hmac]: detail(ids.hmac, "hooks", verdict("hmac")),
  [ids.unchecked]: detail(ids.unchecked, "stripe", null),
  [ids.github]: detail(ids.github, "repo", verdict("github")),
  [ids.unknown]: detail(ids.unknown, "billing", verdict("future-preset")),
};

let base = "";
let root = "";
let api: ReturnType<typeof Bun.serve>;
let handler: ReturnType<typeof Bun.serve>;
let status = 200;
const received: string[] = [];

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "dh-masked-")));
  root = join(base, "app");
  await mkdir(root);
  api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const id = path.split("/").at(-1) ?? "";
      if (
        request.method === "GET" &&
        path === `/v1/environments/${environment}/requests/${id}` &&
        id in requests
      )
        return Response.json(requests[id]);
      return new Response("unexpected", { status: 500 });
    },
  });
  handler = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received.push(await request.text());
      return new Response("handler said private things", { status });
    },
  });
});
afterAll(async () => {
  await api.stop(true);
  await handler.stop(true);
  await rm(base, { recursive: true, force: true });
});

const dh = async (args: ReadonlyArray<string>, stdin?: string) => {
  const child = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../src/main.ts"), ...args],
    {
      cwd: root,
      env: {
        PATH: process.env["PATH"] ?? "",
        DURABLEHOOKS_CONFIG_DIR: join(base, "config"),
        DURABLEHOOKS_DEV_API_PORT: String(api.port),
        DURABLEHOOKS_HOSTED_API_URL: "http://127.0.0.1:1",
        DURABLEHOOKS_ENVIRONMENT: environment,
        DURABLEHOOKS_NO_UPDATE_CHECK: "1",
      },
      stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  for (const secret of secrets) expect(out + err).not.toContain(secret);
  return { code, out, err };
};
const Captured = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      file: Schema.String,
      masked: Schema.Boolean,
      source: Schema.String,
      verification: Schema.NullOr(Schema.String),
      checkedAs: Schema.NullOr(Schema.String),
      placeholders: Schema.Boolean,
      hints: Schema.Array(Schema.String),
    }),
  ),
);
const capture = async (id: string, name: string) => {
  const result = await dh([
    "--local",
    "fixtures",
    "capture",
    id,
    "--name",
    name,
    "--json",
  ]);
  expect(result.code, result.err).toBe(0);
  return Captured(result.out);
};
const summary = Schema.decodeUnknownSync(Schema.fromJsonString(Summary));
const to = () => "127.0.0.1:" + handler.port + "/hook";

test("a capture of a verified Stripe alias saves a masked body and says how to sign and what to restore", async () => {
  const captured = await capture(ids.stripe, "regression");
  expect(captured).toMatchObject({
    masked: true,
    source: "billing",
    verification: "verified",
    checkedAs: "stripe",
    placeholders: true,
  });
  expect(captured.file).toBe(
    join(root, ".durablehooks/fixtures/billing/regression.json"),
  );
  expect(JSON.parse(await readFile(captured.file, "utf8"))).toEqual({
    id: "[redacted]",
    type: "[redacted]",
    livemode: false,
    data: { object: { recurring: null, amount: 0, customer: "[redacted]" } },
  });
  const hints = captured.hints.join("\n");
  expect(hints).toContain("dh dev billing --as stripe --to <address>");
  expect(hints).toContain("--as standard-webhooks");
  expect(hints).toContain(
    "dh timeline " + ids.stripe + " --summary -e " + environment,
  );
  expect(hints).toContain("Then: dh trigger billing regression --dev");

  const person = await dh([
    "--local",
    "fixtures",
    "capture",
    ids.stripe,
    "--name",
    "regression-2",
  ]);
  expect(person.code, person.err).toBe(0);
  expect(person.out).toContain("values masked");
  expect(person.out).toContain("dh dev billing --as stripe --to <address>");
}, 30000);

test("other schemes are named only as dh knows them, never guessed from a source's name", async () => {
  const hmac = await capture(ids.hmac, "custom-check");
  expect(hmac.checkedAs).toBe("hmac");
  expect(hmac.hints.join("\n")).toContain("dh dev cannot sign that check");
  expect(hmac.hints.join("\n")).not.toContain("--as hmac");

  const unchecked = await capture(ids.unchecked, "unchecked");
  expect(unchecked).toMatchObject({ verification: null, checkedAs: null });
  expect(unchecked.hints.join("\n")).not.toContain("--as stripe");

  const github = await capture(ids.github, "pushed");
  expect(github.hints.join("\n")).toContain("x-github-event");

  const unknown = await capture(ids.unknown, "unknown");
  expect(unknown).toMatchObject({
    verification: "verified",
    checkedAs: null,
  });
}, 30000);

test("the capture uses the selected local target, and a send of placeholders warns while keeping its status and exit code", async () => {
  // The cold user's mistake: selected without --as, so sends are unsigned.
  expect((await dh(["dev", "billing", "--to", to()])).code).toBe(0);
  const unsigned = await capture(ids.stripe, "selected");
  expect(unsigned.hints[0]).toContain(
    "dh dev billing --as stripe --to " + to(),
  );
  expect(
    (await dh(["dev", "billing", "--as", "stripe", "--to", to()])).code,
  ).toBe(0);
  const ready = await capture(ids.stripe, "ready");
  expect(ready.hints[0]).toContain(
    "Local sends for billing are signed as stripe.",
  );

  status = 200;
  const passed = await dh([
    "trigger",
    "billing",
    "regression",
    "--dev",
    "--json",
  ]);
  expect(passed.code, passed.err).toBe(0);
  const pass = summary(passed.out);
  expect(pass.ok).toBe(true);
  expect(pass.attempts.at(-1)?.status).toBe(200);
  expect(pass.warning).toContain('"[redacted]" placeholders');
  expect(pass.warning).toContain("only that the handler received it");
  expect(pass.next).toBeUndefined();
  expect(received.at(-1)).toContain('"type":"[redacted]"');

  const person = await dh(["trigger", "billing", "regression", "--dev"]);
  expect(person.code).toBe(0);
  expect(person.out).toContain('"[redacted]" placeholders');
  expect(person.out).not.toContain("Next:");

  status = 500;
  const failed = await dh([
    "trigger",
    "billing",
    "regression",
    "--dev",
    "--json",
  ]);
  expect(failed.code).toBe(1);
  const failure = summary(failed.out);
  expect(failure.ok).toBe(false);
  expect(failure.warning).toContain("may come from them");
  expect(failure.next).toBe("dh replay " + failure.id);

  const inspected = await dh(["inspect", failure.id, "--json"]);
  expect(summary(inspected.out).warning).toContain("may come from them");
  status = 200;
  const replayed = await dh(["replay", failure.id, "--json"]);
  expect(replayed.code).toBe(0);
  expect(summary(replayed.out).warning).toContain("only that the handler");

  // A fault tests the signature check, which placeholders do not affect.
  status = 401;
  const fault = await dh([
    "trigger",
    "billing",
    "regression",
    "--dev",
    "--fault",
    "tampered",
    "--json",
  ]);
  expect(fault.code).toBe(0);
  expect(summary(fault.out).warning).toBeUndefined();

  // Synthetic values restored: no warning, and the usual next test.
  status = 200;
  await writeFile(
    join(root, ".durablehooks/fixtures/billing/restored.json"),
    JSON.stringify({ type: "invoice.paid" }),
  );
  const restored = summary(
    (await dh(["trigger", "billing", "restored", "--dev", "--json"])).out,
  );
  expect(restored.warning).toBeUndefined();
  expect(restored.next).toBe(
    "dh trigger billing restored --dev --fault tampered",
  );
}, 30000);

test("the local MCP tools carry the same warning", async () => {
  status = 200;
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
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "trigger_event",
          arguments: { source: "billing", event: "regression" },
        },
      },
    ]
      .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
      .join("\n") + "\n";
  const result = await dh(["mcp", "--dev"], input);
  expect(result.code, result.err).toBe(0);
  expect(result.out).not.toContain("handler said private things");
  const reply = result.out
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { id: number; result: unknown })
    .find((m) => m.id === 2);
  expect(JSON.stringify(reply?.result)).toContain("placeholders");
}, 30000);
