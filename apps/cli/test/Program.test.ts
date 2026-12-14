/**
 * `dh` as a person runs it, a process with its exit code, stdout and
 * stderr, against a stand-in for the API on this machine: no stack. What
 * it says when an identifier names nothing, what a page's flags ask for,
 * when a flag is out of range or a `--field` or `--search` does not read,
 * when a config file is not valid (and that
 * it sends nothing then), when `dh listen` is refused the environment (and
 * that it never opens a socket then),
 * when nothing answers at the local stack's address, and with `--help` on
 * every command.
 *
 * The program is bundled once and each command run from the bundle, which
 * starts in a fraction of the time the source does. A message for a
 * person is plain words: never a stack trace.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogue, Intent } from "@durablehooks/api/Providers";
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { Attempt, Responded } from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  Forbidden,
  noEnvironment,
} from "@durablehooks/tenancy/application/Access";
import { knownGap } from "@durablehooks/testing/KnownGap";
import { DateTime, Schema } from "effect";

/** A stack trace's frames, as Bun and Effect print them. */
const stackFrame = /^\s+at .+[:(]/m;

const environment = "env_01M8F9MCJBW473FFFN7ETJA5S0";
const requestId = "req_01M8F9MCJBW473FFFN7ETJA5S0";
const deliveryId = "dlv_01M8F9MCJBW473FFFN7ETJA5S0";
const listedId = "dlv_01M8F9MCJBW473FFFN7ETJA5S1";
const attemptId = "att_01M8F9MCJBW473FFFN7ETJA5S0";

/**
 * An attempt a destination answered with an error, as `dh attempt` reads
 * it: a JSON body carrying a bidi override, a header carrying an escape
 * sequence, a session header, a cookie that was not kept, and a URL with credentials
 * and a token in its query.
 */
const failedAttempt = new AttemptDetail({
  attempt: new Attempt({
    id: AttemptId.make(attemptId),
    deliveryId: DeliveryId.make(deliveryId),
    number: 1,
    url: "https://user:hunter2@example.test/webhooks?token=sk_live_secret",
    startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
    durationMillis: 22,
    outcome: new Responded({
      status: 500,
      contentType: "application/json",
      bodyExcerpt: new TextEncoder().encode(
        '{"error":"database unavailable","detail":"\\u001b[2J red \u202Egnp.exe","id":12345678901234567890}',
      ),
      headers: {
        headers: [
          { name: "content-type", value: "application/json" },
          { name: "x-request-id", value: "req-1\u001B[2J" },
          { name: "x-session-token", value: "sess_do_not_print" },
          { name: "set-cookie", value: null },
        ],
        cut: false,
      },
    }),
  }),
  sent: {
    added: [
      { _tag: "Shown", name: "webhook-id", value: "msg_1" },
      {
        _tag: "Signature",
        name: "webhook-signature",
        signers: [
          {
            _tag: "Ours",
            secrets: [{ lastFour: "a3f9", standing: "current" }],
          },
        ],
      },
    ],
    forwarded: ["content-type", "user-agent"],
  },
});
/** An environment the caller may not reach: every call about it is refused. */
const notYours = "env_01M8F9MCJBW473FFFN7ETJA5S1";

let directory = "";
let dh = "";
/** The stand-in accepts a replay but cannot report on later attempts. */
let api: ReturnType<typeof Bun.serve>;
/** A port nothing listens on. */
let nowhere = 0;
/** The query of each list of requests the stand-in was asked for. */
const listed: Array<Record<string, string>> = [];
/** Every request that would have changed something. */
const changes: Array<string> = [];
/** Every request to open a relay's socket. */
const upgrades: Array<string> = [];
/** Each connection the stand-in was asked to make, as sent. */
const connected: Array<unknown> = [];
/** Where the stand-in says ingest is served; nowhere unless a test sets it. */
let ingest: string | undefined;
/** The routing the stand-in serves; none unless a test sets it. */
let routingNow: unknown;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "dh-program-"));
  const built = await Bun.build({
    entrypoints: [new URL("../src/main.ts", import.meta.url).pathname],
    target: "bun",
    outdir: join(directory, "dist"),
    naming: "dh.js",
  });
  expect(built.success, built.logs.join("\n")).toBe(true);
  dh = join(directory, "dist", "dh.js");

  api = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (request.method !== "GET") {
        changes.push(`${request.method} ${path}`);
      }
      if (path.endsWith("/relay")) {
        upgrades.push(path);
      }
      if (path.startsWith(`/v1/environments/${notYours}/`)) {
        return Response.json(Schema.encodeSync(Forbidden)(noEnvironment), {
          status: 403,
        });
      }
      if (
        path === `/v1/environments/${environment}/routing/providers` &&
        request.method === "GET"
      )
        return Response.json(catalogue);
      if (
        path === `/v1/environments/${environment}/routing/authorize` &&
        request.method === "POST"
      ) {
        const input: unknown = await request.json();
        if (
          !Schema.is(Intent)(input) ||
          input.provider !== "github" ||
          input.repository !== "example/demo" ||
          "token" in input
        )
          return new Response(null, { status: 400 });
        return Response.json({
          url: "https://app.example/v1/connections/oauth/github/start?ticket=opaque",
          expiresInSeconds: 600,
        });
      }
      if (path === "/v1/addresses" && ingest !== undefined)
        return Response.json({ ingest });
      if (
        path === `/v1/environments/${environment}/routing` &&
        request.method === "GET" &&
        routingNow !== undefined
      )
        return Response.json(routingNow);
      if (
        path === `/v1/environments/${environment}` &&
        routingNow !== undefined
      )
        return Response.json({
          id: environment,
          workspaceId: "ws_01M8F9MCJBW473FFFN7ETJA5S0",
          slug: "q7k2m9x4p1c8",
          name: "production",
          createdAt: "2026-12-01T00:00:00Z",
        });
      if (
        path === `/v1/environments/${environment}/routing/connections` &&
        request.method === "POST"
      ) {
        const input: unknown = await request.json();
        if (
          Schema.is(
            Schema.Struct({
              target: Schema.Struct({
                destination: Schema.Literal("outdated"),
              }),
            }),
          )(input)
        ) {
          return new Response(null, { status: 400 });
        }
        if (
          Schema.is(
            Schema.Struct({
              target: Schema.Struct({ destination: Schema.Literal("taken") }),
            }),
          )(input)
        )
          return Response.json(
            {
              _tag: "DestinationExists",
              name: "taken",
              message:
                "Destination taken already sends to https://example.test/never-display-this.",
            },
            { status: 409 },
          );
        connected.push(input);
        return Response.json({
          version: 1,
          appliedAt: null,
          definition: {
            destinations: { app: { url: "https://example.test" } },
            connections: [{ source: "incoming", destination: "app" }],
          },
        });
      }
      if (
        path ===
        `/v1/environments/${environment}/deliveries/${deliveryId}/attempts/${attemptId}`
      ) {
        return Response.json(
          Schema.encodeSync(Schema.toCodecJson(AttemptDetail))(failedAttempt),
        );
      }
      if (path === `/v1/environments/${environment}/requests`) {
        listed.push(Object.fromEntries(url.searchParams));
        return Response.json({ items: [], next: null });
      }
      if (path === `/v1/environments/${environment}/requests/${requestId}`) {
        return Response.json(
          Schema.encodeSync(RequestNotFound)(
            new RequestNotFound({ id: RequestId.make(requestId) }),
          ),
          { status: 404 },
        );
      }
      if (
        (request.method === "POST" &&
          path ===
            `/v1/environments/${environment}/deliveries/${deliveryId}/replay`) ||
        path === `/v1/environments/${environment}/deliveries` ||
        path === `/v1/environments/${environment}/deliveries/${listedId}`
      ) {
        const at = DateTime.makeUnsafe("2026-12-01T00:00:00Z");
        const delivery = new Delivery({
          id: DeliveryId.make(
            request.method === "POST" ? deliveryId : listedId,
          ),
          environmentId: EnvironmentId.make(environment),
          requestId: RequestId.make(requestId),
          source: "billing",
          destination: "app",
          url: "https://example.test/webhooks",
          timeoutSeconds: 10,
          status: "pending",
          createdAt: at,
          completedAt: null,
          readyAt: at,
          attemptCount: 1,
          retries: 0,
          lastOutcome: "Responded",
          lastDurationMillis: 22,
          responseStatus: 500,
          dueAt: at,
          claimedUntil: null,
        });
        const encoded = Schema.encodeSync(Schema.toCodecJson(Delivery))(
          delivery,
        );
        if (request.method === "POST") return Response.json(encoded);
        return Response.json(
          path.endsWith(listedId)
            ? { delivery: encoded, attempts: [] }
            : { items: [encoded], next: null },
        );
      }
      if (path === `/v1/environments/${environment}/deliveries/${deliveryId}`) {
        return Response.json(
          Schema.encodeSync(DeliveryNotFound)(
            new DeliveryNotFound({ id: DeliveryId.make(deliveryId) }),
          ),
          { status: 404 },
        );
      }
      return new Response(`not served by the stand-in: ${path}`, {
        status: 500,
      });
    },
  });

  const closed = Bun.serve({ port: 0, fetch: () => new Response() });
  nowhere = closed.port ?? 0;
  await closed.stop(true);
}, 60_000);

afterAll(async () => {
  await api.stop(true);
  if (directory !== "") {
    await rm(directory, { recursive: true, force: true });
  }
});

/**
 * `dh` with these arguments, on the local stack at `port` (the stand-in
 * unless told otherwise), with a config directory of its own and none of
 * this machine's `DURABLEHOOKS_*` variables.
 */
const run = async (
  args: ReadonlyArray<string>,
  port: number = api.port ?? 0,
  at: string = environment,
) => {
  const child = Bun.spawn([process.execPath, dh, ...args], {
    env: {
      PATH: process.env["PATH"] ?? "",
      DURABLEHOOKS_CONFIG_DIR: join(directory, "config"),
      DURABLEHOOKS_DEV_API_PORT: String(port),
      DURABLEHOOKS_HOSTED_API_URL: `http://127.0.0.1:${nowhere}`,
      DURABLEHOOKS_ENVIRONMENT: at,
    },
    stdin: "ignore",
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

describe("dh, run as a person runs it", () => {
  test("custom connection refuses to mutate routing without the public ingress origin", async () => {
    const before = changes.length;
    const result = await run([
      "connect",
      "custom",
      "--source",
      "analytics",
      "--verify",
      "stripe",
      "--url",
      "https://example.test",
      "--local",
      "--json",
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(changes.length).toBe(before);
  });
  test("custom connection with --verify asks for the preset and says webhooks are held until there is a secret", async () => {
    ingest = "https://in.example.test";
    try {
      const before = connected.length;
      const result = await run([
        "connect",
        "custom",
        "--source",
        "billing",
        "--verify",
        "stripe",
        "--url",
        "https://example.test",
        "--local",
      ]);
      expect(result.code).toBe(0);
      expect(connected.slice(before)).toEqual([
        {
          target: {
            source: "billing",
            destination: "app",
            url: "https://example.test",
          },
          verify: "stripe",
        },
      ]);
      expect(result.stdout).toContain(
        `Webhook URL: https://in.example.test/in/${environment}/billing`,
      );
      expect(result.stdout).toContain(
        "Webhooks are held until they pass Stripe verification.",
      );
      expect(result.stdout).toContain(
        `dh secrets set billing -e ${environment} --local`,
      );
      expect(result.stdout).toContain(
        `dh trigger billing --list -e ${environment} --local`,
      );
      expect(result.stdout).not.toContain("No provider signature check");

      const json = await run([
        "connect",
        "custom",
        "--source",
        "billing",
        "--verify",
        "stripe",
        "--local",
        "--json",
      ]);
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual({
        endpoint: `https://in.example.test/in/${environment}/billing`,
        version: 1,
        verify: "stripe",
      });
    } finally {
      ingest = undefined;
    }
  });
  test("a manual sender with no examples keeps its own API and environment and offers a real next step", async () => {
    ingest = "https://in.example.test";
    try {
      const origin = `http://127.0.0.1:${api.port}`;
      const result = await run(
        [
          "connect",
          "custom",
          "--source",
          "events",
          "--verify",
          "standard-webhooks",
          "--listen",
          "--url",
          "http://localhost:3000/hook",
          "-e",
          environment,
          "--api-url",
          origin,
        ],
        api.port,
        notYours,
      );
      expect(result.code).toBe(0);
      const flags = `-e ${environment} --api-url ${origin}`;
      expect(result.stdout).toContain(`dh secrets set events ${flags}`);
      const key = `export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination app ${flags})"`;
      expect(result.stdout).toContain(key);
      expect(result.stdout).toContain(`dh listen ${flags}`);
      expect(result.stdout.indexOf(key)).toBeLessThan(
        result.stdout.indexOf(`dh listen ${flags}`),
      );
      expect(result.stdout).not.toContain("--list");
      expect(result.stdout).not.toContain(notYours);
      expect(result.stdout).toContain("sandbox");
    } finally {
      ingest = undefined;
    }
  });

  test("a named sender gets its signing check and can be connected without learning preset flags", async () => {
    ingest = "https://in.example.test";
    try {
      const before = connected.length;
      const result = await run([
        "connect",
        "stripe",
        "--url",
        "https://example.test",
        "--local",
      ]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(
        `dh secrets set stripe -e ${environment} --local`,
      );
      const named = await run([
        "connect",
        "shopify",
        "--source",
        "orders",
        "--destination",
        "shop",
        "--listen",
        "--url",
        "http://localhost:3000/shop",
        "--local",
        "--json",
      ]);
      expect(named.code).toBe(0);
      expect(JSON.parse(named.stdout)).toMatchObject({
        endpoint: `https://in.example.test/in/${environment}/orders`,
        verify: "shopify",
      });
      expect(connected.slice(before)).toEqual([
        {
          target: {
            source: "stripe",
            destination: "app",
            url: "https://example.test",
          },
          verify: "stripe",
        },
        {
          target: {
            source: "orders",
            destination: "shop",
            via: "listen",
            url: "http://localhost:3000/shop",
          },
          verify: "shopify",
        },
      ]);
    } finally {
      ingest = undefined;
    }
  });

  test("an API that cannot decode protected connections needs an upgrade", async () => {
    ingest = "https://in.example.test";
    try {
      const result = await run([
        "connect",
        "stripe",
        "--destination",
        "outdated",
        "--url",
        "https://example.test/new",
        "--local",
      ]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Update the Durablehooks server");
      expect(result.stdout).toBe("");
    } finally {
      ingest = undefined;
    }
  });

  test("a destination conflict names the flag without repeating its private URL", async () => {
    ingest = "https://in.example.test";
    try {
      const result = await run([
        "connect",
        "stripe",
        "--destination",
        "taken",
        "--url",
        "https://example.test/other",
        "--local",
      ]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("--destination");
      expect(result.stderr).toContain("--url");
      expect(result.stderr).not.toContain("never-display-this");
    } finally {
      ingest = undefined;
    }
  });

  test("a custom connection requires a decision before any route can be added", async () => {
    ingest = "https://in.example.test";
    try {
      const before = connected.length;
      const args = [
        "connect",
        "custom",
        "--source",
        "open",
        "--url",
        "https://example.test",
        "--local",
      ];
      const missing = await run(args);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain("--verify");
      expect(missing.stderr).toContain("none");
      expect(connected.length).toBe(before);
      const result = await run([...args, "--verify", "none"]);
      expect(result.code).toBe(0);
      expect(connected.slice(before)).toEqual([
        {
          target: {
            source: "open",
            destination: "app",
            url: "https://example.test",
          },
          verify: "none",
        },
      ]);
      expect(result.stdout).toContain("No signature check added.");
    } finally {
      ingest = undefined;
    }
  });
  test("a preset no one has, or --verify on a provider, is refused before anything is sent", async () => {
    ingest = "https://in.example.test";
    try {
      const before = changes.length;
      const unknown = await run([
        "connect",
        "custom",
        "--source",
        "billing",
        "--verify",
        "strip",
        "--url",
        "https://example.test",
        "--local",
      ]);
      const provider = await run([
        "connect",
        "github",
        "--repo",
        "example/demo",
        "--verify",
        "stripe",
        "--local",
      ]);
      expect(unknown.code).toBe(1);
      expect(unknown.stdout + unknown.stderr).toContain("stripe");
      expect(unknown.stderr).not.toMatch(stackFrame);
      expect(provider.code).toBe(1);
      expect(provider.stderr).toContain("--verify is for dh connect custom.");
      expect(provider.stderr).not.toMatch(stackFrame);
      for (const option of [
        ["--verify", "none"],
        ["--oauth"],
        ["--mode", "sandbox"],
      ]) {
        const incorrect = await run([
          "connect",
          "stripe",
          "--local",
          ...option,
        ]);
        expect(incorrect.code).toBe(1);
        expect(incorrect.stderr).toContain("stripe");
      }
      expect(changes.length).toBe(before);
    } finally {
      ingest = undefined;
    }
  });
  test("an identifier that names nothing exits non-zero with a plain message", async () => {
    const cases = [
      [
        ["requests", "get", requestId],
        `No request ${requestId} in this environment.`,
      ],
      [
        ["deliveries", "get", deliveryId],
        `No delivery ${deliveryId} in this environment.`,
      ],
    ] as const;
    for (const [args, says] of cases) {
      const result = await run(["--local", ...args]);
      expect({ args, code: result.code, stdout: result.stdout }).toEqual({
        args,
        code: 1,
        stdout: "",
      });
      expect(result.stderr.trim()).toBe(says);
    }

    // Not even shaped like one: refused before anything is asked.
    const malformed = await run(["--local", "requests", "get", "nonsense"]);
    expect(malformed.code).toBe(1);
    expect(malformed.stderr).toContain(
      'Invalid value for argument <request-id>: "nonsense"',
    );
    expect(malformed.stderr).not.toMatch(stackFrame);
  });

  test("--limit and --before ask the API for that page", async () => {
    const result = await run([
      "--local",
      "requests",
      "list",
      "--limit",
      "2",
      "--before",
      requestId,
    ]);

    expect(result).toEqual({
      code: 0,
      stdout: "No requests yet.\n",
      stderr: "",
    });
    expect(listed.at(-1)).toMatchObject({ limit: "2", before: requestId });
  });

  test("a --limit out of range is refused with a plain message", async () => {
    const result = await run(["--local", "requests", "list", "--limit", "101"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("100");
    expect(result.stderr).not.toMatch(stackFrame);
  });

  test("a --field or a --search that does not read is refused with what is wrong, before anything is asked", async () => {
    const before = listed.length;
    const cases = [
      [["--field", "data.*"], '"data.*" is not a path a list can read'],
      [["--search", "a..b:1"], `"a..b" is not a field's path`],
    ] as const;
    for (const [flags, says] of cases) {
      const refused = await run(["--local", "requests", "list", ...flags]);
      expect({ flags, code: refused.code, stdout: refused.stdout }).toEqual({
        flags,
        code: 1,
        stdout: "",
      });
      expect(refused.stderr).toContain(says);
      expect(refused.stderr).not.toMatch(stackFrame);
    }
    expect(listed.length).toBe(before);
  });

  test("a config file that is not valid is refused with what is wrong, and nothing is sent", async () => {
    const fixture = (name: string) =>
      new URL(`./fixtures/${name}`, import.meta.url).pathname;
    const broken = [
      [
        "unknown-destination.config.ts",
        'connection stripe -> ap: there is no destination "ap"',
      ],
      [
        "invalid-url.config.ts",
        'Expected an http or https URL\n  at ["destinations"]["app"]["url"]',
      ],
      [
        "timeout-out-of-range.config.ts",
        "a whole number of seconds from 1 to 30",
      ],
    ] as const;
    const before = changes.length;
    for (const [file, says] of broken) {
      const refused = await run([
        "--local",
        "apply",
        "--config",
        fixture(file),
      ]);
      expect({ file, code: refused.code, stdout: refused.stdout }).toEqual({
        file,
        code: 1,
        stdout: "",
      });
      expect(refused.stderr).toContain(says);
      expect(refused.stderr).not.toContain("    at ");
    }
    expect(changes.slice(before)).toEqual([]);
  });

  test("dh listen on an environment that is not the caller's is refused, and never listens", async () => {
    const refused = await run(["--local", "listen"], api.port ?? 0, notYours);

    expect(refused.code).toBe(1);
    expect(refused.stderr.trim()).toBe(
      "You do not have access to this environment.",
    );
    expect(upgrades).toEqual([]);
  });

  test("dh inbox prints a capture URL routing gives no handler or check, and changes nothing", async () => {
    const before = changes.length;
    ingest = "https://in.example.test";
    routingNow = {
      version: 3,
      appliedAt: "2026-12-01T00:00:00Z",
      definition: {
        destinations: { app: { url: "https://app.example.test/hooks" } },
        connections: [{ source: "inbox", destination: "app" }],
        sources: { "inbox-2": { verify: "stripe" } },
      },
    };
    try {
      const plain = await run(["--local", "inbox"]);
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout).toBe(
        "https://in.example.test/in/q7k2m9x4p1c8/inbox-3\n",
      );
      // A hint, not a command: a pasted `dh connect` would carry none of
      // the target given here (`--local`), and could route another
      // environment; nor a placeholder for a handler or a secret.
      expect(plain.stderr.trim()).toBe(
        "Capture only: not forwarded or verified. To forward it, see dh connect --help",
      );
      expect(plain.stderr).not.toMatch(/dh connect custom|<|whsec_/);

      const json = await run(["--local", "inbox", "--json"]);
      expect(json.code, json.stderr).toBe(0);
      expect(json.stderr).toBe("");
      expect(JSON.parse(json.stdout)).toEqual({
        url: "https://in.example.test/in/q7k2m9x4p1c8/inbox-3",
        source: "inbox-3",
        environmentId: environment,
        routingVersion: 3,
        mode: "capture",
      });

      // Without the ingest origin there is no URL to give, not half of one.
      ingest = undefined;
      const unknown = await run(["--local", "inbox"]);
      expect(unknown.code).toBe(1);
      expect(unknown.stdout).toBe("");
      expect(unknown.stderr).not.toMatch(stackFrame);
    } finally {
      ingest = undefined;
      routingNow = undefined;
    }
    expect(changes.length).toBe(before);
  });

  test("with no stack running, dh says nothing answered and how to start one", async () => {
    const result = await run(["--local", "requests", "list"], nowhere);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `Nothing answered at http://localhost:${nowhere}.\nStart the local stack (bun run dev), or pass --api-url.\n`,
    );
  });

  test("dh attempt shows the response as text, laid out, without anything a terminal obeys or a credential", async () => {
    const result = await run(["attempt", deliveryId, attemptId, "--local"]);
    expect(result.code, result.stderr).toBe(0);
    // The body was printed as a numbered map of its bytes.
    expect(result.stdout).not.toMatch(/"0":\s*123/);
    expect(result.stdout).toContain(`attempt 1 of ${deliveryId}  ${attemptId}`);
    expect(result.stdout).toContain("response  500  application/json");
    expect(result.stdout).toContain('  "error": "database unavailable",');
    // Every digit the destination sent, not what a double keeps of them.
    expect(result.stdout).toContain('"id": 12345678901234567890');
    expect(result.stdout).toContain(
      "https://***@example.test/webhooks?token=***",
    );
    expect(result.stdout).toContain("  x-session-token: (hidden)");
    expect(result.stdout).toContain("  set-cookie: (not kept)");
    expect(result.stdout).toContain(
      "  webhook-signature: signed with your destination's secret ending a3f9",
    );
    expect(result.stdout).toContain(
      "  forwarded from the request: content-type, user-agent",
    );
    for (const never of [
      "hunter2",
      "sk_live_secret",
      "sess_do_not_print",
      "\u001B",
      "\u202E",
    ]) {
      expect(result.stdout).not.toContain(never);
    }
  });

  test("dh attempt --json is the API's encoding, the body in base64", async () => {
    const result = await run([
      "attempt",
      deliveryId,
      attemptId,
      "--local",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(
      Schema.encodeSync(Schema.toCodecJson(AttemptDetail))(failedAttempt),
    );
  });

  test("dh deliveries replay says the replay was accepted and the 500 came before it, and how to read the result", async () => {
    const result = await run(["deliveries", "replay", deliveryId, "--local"]);
    expect(result.code, result.stderr).toBe(0);
    // It read `pending  500`, as if the replay had failed.
    expect(result.stdout).not.toMatch(/pending\s+500/);
    expect(result.stdout.trim()).toBe(
      [
        `Replay accepted. ${deliveryId} to app: pending, attempt 2 next; before the replay, attempt 1 got 500`,
        `Check the result: dh deliveries get ${deliveryId} -e ${environment} --local`,
      ].join("\n"),
    );
    const json = await run([
      "deliveries",
      "replay",
      deliveryId,
      "--local",
      "--json",
    ]);
    expect(json.code, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      id: deliveryId,
      status: "pending",
      responseStatus: 500,
      attemptCount: 1,
    });
  });

  test("--json with a mistyped identifier prints nothing on stdout", async () => {
    const result = await run([
      "--local",
      "requests",
      "get",
      "nonsense",
      "--json",
    ]);

    expect(result.code).toBe(1);
    knownGap(
      "a usage error prints the command's whole help on stdout as well as on stderr, so a script reading --json gets help text",
      () => expect(result.stdout).toBe(""),
    );
  });
});

/** The subcommands a help text lists, by their first name. */
const subcommandsIn = (help: string): ReadonlyArray<string> => {
  const section = help.split(/^SUBCOMMANDS$/m)[1] ?? "";
  return section
    .split("\n")
    .map((line) => /^ {2}([a-z][a-z-]*)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
};

describe("dh --help", () => {
  test("describes every command and subcommand", async () => {
    const root = await run(["--help"]);
    expect(root.code).toBe(0);
    const groups = subcommandsIn(root.stdout);
    expect(groups).toEqual([
      "doctor",
      "init",
      "demo",
      "send",
      "trigger",
      "subscribe",
      "publish",
      "dev",
      "events",
      "example",
      "inspect",
      "replay",
      "scenario",
      "fixtures",
      "providers",
      "connect",
      "mcp",
      "verify",
      "tail",
      "requests",
      "deliveries",
      "issues",
      "activity",
      "apply",
      "routing",
      "inbox",
      "sandbox",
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
      "invitations",
      "usage",
      "billing",
      "views",
      "timeline",
      "attempt",
    ]);

    const groupHelp = await Promise.all(
      groups.map(async (group) => ({
        command: [group],
        help: await run([group, "--help"]),
      })),
    );
    const subcommands = groupHelp.flatMap(({ command, help }) =>
      subcommandsIn(help.stdout).map((sub) => [...command, sub]),
    );
    const subHelp = await Promise.all(
      subcommands.map(async (command) => ({
        command,
        help: await run([...command, "--help"]),
      })),
    );

    expect(subcommands.length).toBeGreaterThan(10);
    for (const { command, help } of [...groupHelp, ...subHelp]) {
      expect({ command, code: help.code, stderr: help.stderr }).toEqual({
        command,
        code: 0,
        stderr: "",
      });
      expect(help.stdout).toContain(`USAGE\n  dh ${command.join(" ")}`);
      expect(help.stdout).toContain("DESCRIPTION");
    }
  }, 30_000);
});

test("dh mcp speaks JSON-RPC on stdout, discovers both providers and never offers credential parameters", async () => {
  const input =
    [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "dh-test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list", params: {} },
      {
        id: 97,
        method: "tools/call",
        params: {
          name: "list_outgoing_events",
          arguments: { recipient: "acme", deliveries: "failed" },
        },
      },
      {
        id: 98,
        method: "tools/call",
        params: {
          name: "subscribe_endpoint",
          arguments: {
            recipient: "acme",
            endpoint: "main",
            url: "https://example.com/events",
            events: ["invoice.paid"],
            confirmed: true,
          },
        },
      },
      {
        id: 99,
        method: "tools/call",
        params: {
          name: "publish_event",
          arguments: {
            id: "inv_42",
            type: "invoice.paid",
            recipient: "acme",
            data: {},
            confirmed: true,
          },
        },
      },
      {
        id: 14,
        method: "tools/call",
        params: {
          name: "connect_custom",
          arguments: {
            source: "billing",
            destination: "outdated",
            verify: "stripe",
          },
        },
      },
      {
        id: 8,
        method: "tools/call",
        params: {
          name: "test_custom",
          arguments: { source: "sales", body: "{}", confirmed: true },
        },
      },
      {
        id: 7,
        method: "tools/call",
        params: {
          name: "replay_delivery",
          arguments: { deliveryId, confirmed: true },
        },
      },
      {
        id: 3,
        method: "tools/call",
        params: { name: "list_providers", arguments: {} },
      },
      {
        id: 4,
        method: "tools/call",
        params: {
          name: "connect_provider",
          arguments: {
            provider: "polar",
            source: "sales",
            destination: "app",
            sandbox: true,
            register: true,
          },
        },
      },
      {
        id: 5,
        method: "tools/call",
        params: {
          name: "authorize_provider",
          arguments: {
            provider: "github",
            repository: "example/demo",
            source: "changes",
            destination: "app",
          },
        },
      },
      {
        id: 6,
        method: "tools/call",
        params: {
          name: "connect_custom",
          arguments: {
            source: "incoming",
            via: "listen",
            verify: "none",
            destination: "app",
            url: "https://example.test",
          },
        },
      },
      {
        id: 11,
        method: "tools/call",
        params: {
          name: "connect_custom",
          arguments: {
            source: "billing",
            destination: "app",
            url: "https://example.test",
            verify: "stripe",
          },
        },
      },
      {
        id: 13,
        method: "tools/call",
        params: {
          name: "connect_custom",
          arguments: { source: "unchecked", destination: "app" },
        },
      },
      {
        id: 12,
        method: "tools/call",
        params: {
          name: "connect_custom",
          arguments: { source: "billing", destination: "app", verify: "strip" },
        },
      },
      {
        id: 9,
        method: "tools/call",
        params: { name: "list_deliveries", arguments: {} },
      },
      {
        id: 10,
        method: "tools/call",
        params: { name: "get_delivery", arguments: { deliveryId: listedId } },
      },
    ]
      .map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }))
      .join("\n") + "\n";
  const child = Bun.spawn([process.execPath, dh, "mcp", "--local"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      DURABLEHOOKS_CONFIG_DIR: join(directory, "config"),
      DURABLEHOOKS_DEV_API_PORT: String(api.port),
      DURABLEHOOKS_ENVIRONMENT: environment,
      DURABLEHOOKS_POLAR_TOKEN: "never-forward-this",
    },
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code).toBe(0);
  expect(stdout + stderr).not.toContain("never-forward-this");
  const messages = stdout
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          id: number;
          result: {
            tools?: Array<{ name: string; inputSchema: unknown }>;
            isError?: boolean;
          };
        },
    );
  const tools = messages.find((m) => m.id === 2)?.result.tools;
  expect(tools?.map((t) => t.name).sort()).toEqual([
    "authorize_provider",
    "connect_custom",
    "connect_provider",
    "get_delivery",
    "get_timeline",
    "list_connections",
    "list_deliveries",
    "list_outgoing_events",
    "list_providers",
    "list_subscriptions",
    "publish_event",
    "replay_delivery",
    "subscribe_endpoint",
    "test_connection",
    "test_custom",
  ]);
  expect(JSON.stringify(tools?.map((t) => t.inputSchema))).not.toMatch(
    /token|secret|credential/i,
  );
  expect(JSON.stringify(messages.find((m) => m.id === 7)?.result)).toContain(
    "--allow-replay",
  );
  expect(JSON.stringify(messages.find((m) => m.id === 8)?.result)).toContain(
    "--allow-custom-test",
  );
  expect(JSON.stringify(messages.find((m) => m.id === 98)?.result)).toContain(
    "--allow-subscribe",
  );
  expect(JSON.stringify(messages.find((m) => m.id === 99)?.result)).toContain(
    "--allow-publish",
  );
  expect(messages.find((m) => m.id === 97)?.result).toMatchObject({
    structuredContent: { items: [], next: null },
  });
  expect(listed.at(-1)).toMatchObject({
    origin: "outgoing",
    source: "@acme",
    deliveries: "failed",
  });
  const providers = JSON.stringify(messages.find((m) => m.id === 3)?.result);
  expect(providers).toContain("structuredContent");
  expect(providers).toContain("subscription.active");
  expect(providers).toContain("pull_request");
  expect(messages.find((m) => m.id === 6)?.result).toMatchObject({
    structuredContent: {
      environmentId: environment,
      version: 1,
      verify: "none",
      next: expect.stringContaining("No signature check added."),
    },
  });
  expect(JSON.stringify(messages.find((m) => m.id === 6)?.result)).toContain(
    "destination signing secret",
  );
  expect(messages.find((m) => m.id === 13)).toHaveProperty("error");
  expect(JSON.stringify(messages.find((m) => m.id === 14)?.result)).toContain(
    "Update the Durablehooks server",
  );
  expect(connected).not.toContainEqual(
    expect.objectContaining({
      target: expect.objectContaining({ source: "unchecked" }),
    }),
  );
  expect(messages.find((m) => m.id === 11)?.result).toMatchObject({
    structuredContent: {
      environmentId: environment,
      version: 1,
      verify: "stripe",
      next: `Webhooks are held until they pass Stripe verification. If the secret is missing, run dh secrets set billing -e ${environment} --local in a terminal. Never paste a signing secret into chat.`,
    },
  });
  // A preset no one has is refused by the tool's own schema, naming them.
  expect(
    JSON.stringify(
      (messages.find((m) => m.id === 12) as { error?: unknown } | undefined)
        ?.error,
    ),
  ).toContain("standard-webhooks");
  const schemaOf = (name: string) =>
    JSON.stringify(tools?.find((t) => t.name === name)?.inputSchema);
  expect(schemaOf("connect_custom")).toContain('"verify"');
  expect(schemaOf("connect_custom")).toContain('"standard-webhooks"');
  expect(schemaOf("connect_provider")).not.toContain('"verify"');
  expect(new Set(messages.map((m) => m.id)).size).toBe(messages.length);
  const summary = { deliveryId: listedId, requestId, attempts: 1 };
  expect(messages.find((m) => m.id === 9)?.result).toMatchObject({
    structuredContent: { items: [summary] },
  });
  expect(messages.find((m) => m.id === 10)?.result).toMatchObject({
    structuredContent: summary,
  });
  expect(stdout).not.toContain("https://example.test/webhooks");
  // One line for each change: the two connections made.
  expect(stderr.trim().split("\n")).toEqual(
    Array.from(
      { length: 2 },
      () => `→ ${environment} at http://localhost:${api.port}`,
    ),
  );
  expect(messages.find((m) => m.id === 4)?.result.isError).toBe(true);
  expect(messages.find((m) => m.id === 5)?.result).toMatchObject({
    structuredContent: {
      url: "https://app.example/v1/connections/oauth/github/start?ticket=opaque",
      expiresInSeconds: 600,
    },
  });
}, 15000);

test("managed MCP replay acknowledges acceptance without passing off a prior response as a new one", async () => {
  const input =
    [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "dh-test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "replay_delivery",
          arguments: { deliveryId, confirmed: true },
        },
      },
    ]
      .map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }))
      .join("\n") + "\n";
  const child = Bun.spawn(
    [process.execPath, dh, "mcp", "--local", "--allow-replay"],
    {
      env: {
        PATH: process.env["PATH"] ?? "",
        DURABLEHOOKS_CONFIG_DIR: join(directory, "config"),
        DURABLEHOOKS_DEV_API_PORT: String(api.port),
        DURABLEHOOKS_ENVIRONMENT: environment,
      },
      stdin: Buffer.from(input),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code, stderr).toBe(0);
  const replies = stdout
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          id: number;
          result: { structuredContent?: unknown };
        },
    );
  expect(replies.find((r) => r.id === 2)?.result.structuredContent).toEqual({
    accepted: true,
    deliveryId,
  });
});
