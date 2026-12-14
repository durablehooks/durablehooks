/** Only the browser session can authorize the app or release a proposed
 * write. Exercise discovery, the web binding, D1 and a real environment. */
import { expect } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import * as Test from "@alchemy.run/test/Bun";
import { Effect, Schema } from "effect";
import * as Probe from "../../dogfood/probe/test/Harness.ts";
import * as Lanes from "./Lanes.ts";
import * as Stack from "./Stack.ts";

const owner = Lanes.person("mcp", "owner");
const reader = Lanes.person("mcp", "reader");
const { test, stack } = Stack.make({ signUp: [owner, reader] });
const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const cookieOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const form = (fields: Record<string, string>) => ({
  method: "POST",
  body: new URLSearchParams(fields),
  redirect: "manual" as const,
});
const signed = async (origin: string, email: string) => {
  const credentials = { email, password: "local test passphrase" };
  const send = (path: string, data: object) =>
    fetch(origin + "/api/auth/" + path, {
      ...json(data),
      headers: { ...json(data).headers, origin },
    });
  await send("sign-up/email", { name: "Tester", ...credentials });
  const session = await send("sign-in/email", credentials);
  expect(session.status).toBe(200);
  return cookieOf(session);
};
const Id = Schema.Struct({
  id: Schema.String,
  slug: Schema.optionalKey(Schema.String),
});
const connect = async (origin: string, email: string, write: boolean) => {
  const cookie = await signed(origin, email);
  const create = async (path: string, name: string) => {
    const response = await fetch(origin + path, {
      ...json({ name }),
      headers: { "content-type": "application/json", origin, cookie },
    });
    expect(response.ok).toBe(true);
    return Schema.decodeUnknownSync(Id)(await response.json());
  };
  const { id: workspace } = await create("/v1/workspaces", "App tests");
  const { id: environmentId, slug } = await create(
    "/v1/workspaces/" + workspace + "/environments",
    "production",
  );
  const resource = origin + "/mcp";
  const redirect_uri = "http://127.0.0.1:3000/callback";
  const registered = await fetch(
    resource + "/register",
    json({
      client_name: "Local <client>",
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
    }),
  );
  expect(registered.status).toBe(201);
  const { client_id } = Schema.decodeUnknownSync(
    Schema.Struct({ client_id: Schema.String }),
  )(await registered.json());
  const code_verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri,
    resource,
    state: "check",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    code_challenge_method: "S256",
    ...(write ? { scope: "webhooks:read events:publish" } : {}),
  });
  const authorize = resource + "/authorize?" + query.toString();
  const writeOnly = new URL(authorize);
  writeOnly.searchParams.set("scope", "events:publish");
  const broader = await fetch(writeOnly, { headers: { cookie } });
  expect(broader.status).toBe(400);
  expect(await broader.json()).toEqual({ error: "invalid_scope" });
  const consent = await fetch(authorize, { headers: { cookie } });
  expect(consent.status).toBe(200);
  const html = await consent.text();
  expect(html.includes("Local &lt;client&gt;")).toBe(true);
  expect(html.includes('name="events:publish"')).toBe(write);
  const approved = await fetch(authorize, {
    ...form({
      decision: "allow",
      duration: "day",
      environmentId,
      "events:publish": "on",
    }),
    headers: { origin, cookie: cookie + "; " + cookieOf(consent) },
  });
  expect(approved.status).toBe(303);
  const callback = new URL(approved.headers.get("location") ?? "");
  expect(callback.searchParams.get("state")).toBe("check");
  const exchange = {
    code: callback.searchParams.get("code") ?? "",
    grant_type: "authorization_code",
    client_id,
    resource,
    code_verifier,
    redirect_uri,
  };
  const token = (fields: Record<string, string>) =>
    fetch(resource + "/token", form(fields));
  expect(
    (await token({ ...exchange, code_verifier: "x".repeat(43) })).status,
  ).toBe(400);
  const granted = await token(exchange);
  expect(granted.status).toBe(200);
  const { access_token, scope, refresh_token } = Schema.decodeUnknownSync(
    Schema.Struct({
      access_token: Schema.String,
      refresh_token: Schema.String,
      scope: Schema.String,
    }),
  )(await granted.json());
  expect(scope).toBe(write ? "webhooks:read events:publish" : "webhooks:read");
  expect((await token(exchange)).status).toBe(400);
  const rpc = (
    method: string,
    params: object = {},
    extra: Record<string, string> = {},
  ) =>
    fetch(resource, {
      ...json({ jsonrpc: "2.0", id: 1, method, params }),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + access_token,
        ...extra,
      },
    });
  const call = async (name: string, args: object = {}) => {
    const r = await rpc("tools/call", { name, arguments: args });
    expect(r.status).toBe(200);
    const { result } = Schema.decodeUnknownSync(
      Schema.Struct({
        result: Schema.Struct({
          content: Schema.Array(Schema.Struct({ text: Schema.String })),
          isError: Schema.optionalKey(Schema.Boolean),
        }),
      }),
    )(await r.json());
    return {
      text: result.content[0]?.text ?? "",
      failed: result.isError === true,
    };
  };
  return { cookie, environmentId, rpc, call, slug, client_id, refresh_token };
};

const event = {
  recipient: "member",
  type: "invoice.paid",
  id: "invoice-1",
  data: { private: "never-read-back" },
  confirmed: true,
};
test(
  "MCP defaults to scoped reads and cannot use dashboard credentials or foreign origins",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    yield* Test.getWhenReady(webUrl + "/api/auth/ok");
    yield* Effect.promise(async () => {
      const challenge = await fetch(webUrl + "/mcp", { method: "POST" });
      expect(challenge.status).toBe(401);
      expect(challenge.headers.get("www-authenticate")).toContain(
        webUrl + "/.well-known/oauth-protected-resource/mcp",
      );
      const meta = await fetch(
        webUrl + "/.well-known/oauth-protected-resource/mcp",
      );
      expect(await meta.json()).toMatchObject({
        resource: webUrl + "/mcp",
        authorization_servers: [webUrl],
      });
      const { rpc, call, cookie, environmentId } = await connect(
        webUrl,
        reader,
        false,
      );
      expect(
        (await rpc("initialize", { protocolVersion: "2025-11-25" })).status,
      ).toBe(200);
      expect(
        (await rpc("ping", {}, { origin: "https://other.example" })).status,
      ).toBe(403);
      expect(
        (await rpc("ping", {}, { authorization: "", cookie })).status,
      ).toBe(401);
      const catalog = await (await rpc("tools/list")).text();
      expect(catalog).not.toContain("publish_event");
      expect(catalog).not.toContain("report_investigation_outcome");
      expect(
        (
          await call("report_investigation_outcome", {
            consent: true,
            outcome: "unresolved",
            fallback: "none",
          })
        ).failed,
      ).toBe(true);
      const identity = (await call("get_environment")).text;
      expect(identity).toContain(environmentId);
      expect(identity).toMatch(/"ingestSlugHash":\s*"[A-Za-z0-9_-]{43}"/);
      expect((await call("publish_event", event)).failed).toBe(true);
    });
  }),
  Stack.timeout,
);

test(
  "a proposed publication needs one browser approval and stops on revocation",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    yield* Test.getWhenReady(webUrl + "/api/auth/ok");
    yield* Effect.promise(async () => {
      const { rpc, call, cookie } = await connect(webUrl, owner, true);
      const list = () => call("list_outgoing_events");
      expect(
        (await call("publish_event", { ...event, confirmed: false })).failed,
      ).toBe(true);
      const proposed = await call("publish_event", event);
      expect(proposed.failed).toBe(false);
      const { operationId, reviewUrl } = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            operationId: Schema.String,
            reviewUrl: Schema.String,
          }),
        ),
      )(proposed.text);
      expect(reviewUrl.startsWith(webUrl + "/mcp/review?")).toBe(true);
      expect((await list()).text).not.toContain(event.type);
      const other = await signed(webUrl, reader);
      const stranger = await fetch(reviewUrl, { headers: { cookie: other } });
      expect(stranger.status).toBe(409);
      expect((await stranger.text()).includes(event.data.private)).toBe(false);
      const review = await fetch(reviewUrl, { headers: { cookie } });
      expect(review.headers.get("cache-control")).toContain("no-store");
      expect((await review.text()).includes("Approve once")).toBe(true);
      const approve = (origin: string) =>
        fetch(reviewUrl, {
          ...form({ decision: "approve" }),
          headers: { origin, cookie },
        });
      expect((await approve("https://other.example")).status).toBe(403);
      const approvals = await Promise.all([approve(webUrl), approve(webUrl)]);
      expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await call("get_operation", { operationId })).text).toContain(
        "accepted",
      );
      const sent = await list();
      expect(sent.text).toContain(event.type);
      expect(sent.text).not.toContain(event.data.private);
      const apps = await (
        await fetch(webUrl + "/mcp/apps", { headers: { cookie } })
      ).text();
      expect(apps.includes("publish_event")).toBe(true);
      expect(apps.includes(event.data.private)).toBe(false);
      const grantId = /name="grantId" value="([^"]+)"/.exec(apps)?.[1] ?? "";
      const pending = await call("publish_event", {
        ...event,
        id: "invoice-2",
      });
      const { reviewUrl: stale } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ reviewUrl: Schema.String })),
      )(pending.text);
      const revoked = await fetch(webUrl + "/mcp/apps", {
        ...form({ grantId }),
        headers: { origin: webUrl, cookie },
      });
      expect(revoked.status).toBe(303);
      expect(
        (
          await fetch(stale, {
            ...form({ decision: "approve" }),
            headers: { origin: webUrl, cookie },
          })
        ).status,
      ).toBe(409);
      expect((await rpc("tools/list")).status).toBe(401);
    });
  }),
  Stack.timeout,
);

// Provision only through the browser API. From here on the probe sees the
// public MCP and ingest contracts and the real dispatcher's signed request.
test(
  "a read-only grant powers the isolated probe through two rotations and a signed delivery",
  Effect.gen(function* () {
    const { webUrl, ingestUrl } = yield* stack;
    yield* Test.getWhenReady(webUrl + "/api/auth/ok");
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          hostname: "127.0.0.1",
          fetch: (request) => handle(request),
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    );
    const runner = randomBytes(32).toString("base64url");
    const vars = yield* Effect.promise(async () => {
      const { cookie, environmentId, client_id, slug, refresh_token } =
        await connect(webUrl, owner, false);
      const endpoint = webUrl + "/v1/environments/" + environmentId;
      const headers = { origin: webUrl, cookie };
      const put = async (path: string, body: object) => {
        const response = await fetch(endpoint + path, {
          ...json(body),
          method: "PUT",
          headers: { ...headers, "content-type": "application/json" },
        });
        expect(response.ok).toBe(true);
      };
      const sender = "whsec_" + randomBytes(32).toString("base64url");
      await put("/routing", {
        sources: { "mcp-probe": { verify: "stripe" } },
        destinations: {
          "mcp-sink": { url: "http://127.0.0.1:" + server.port + "/sink" },
        },
        connections: [{ source: "mcp-probe", destination: "mcp-sink" }],
      });
      await put("/sources/mcp-probe/secret", { secret: sender });
      const response = await fetch(endpoint + "/destinations/mcp-sink/secret", {
        headers,
      });
      expect(response.ok).toBe(true);
      const { secret } = Schema.decodeUnknownSync(
        Schema.Struct({ secret: Schema.String }),
      )(await response.json());
      return {
        MCP_PROBE_ENVIRONMENT_ID: environmentId,
        MCP_PROBE_SLUG: slug ?? "",
        MCP_PROBE_ROUTING_VERSION: "1",
        MCP_PROBE_CLIENT_ID: client_id,
        MCP_PROBE_REFRESH_TOKEN: refresh_token,
        MCP_PROBE_SOURCE_SECRET: sender,
        MCP_PROBE_DESTINATION_SECRET: secret,
        MCP_PROBE_RUNNER_TOKEN: runner,
        MCP_PROBE_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
      };
    });
    const app = yield* Probe.make(vars, async (request) => {
      const url = new URL(request.url);
      const local = new URL(
        url.pathname,
        url.hostname === "in.durablehooks.com" ? ingestUrl : webUrl,
      );
      if (!["127.0.0.1", "localhost"].includes(local.hostname))
        throw new Error("local only");
      let body = await request.text();
      if (url.pathname === "/mcp/token") {
        const fields = new URLSearchParams(body);
        expect(fields.get("resource")).toBe("https://durablehooks.com/mcp");
        fields.set("resource", webUrl + "/mcp");
        body = fields.toString();
      }
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      return fetch(local, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
      });
    });
    const handle: (request: Request) => Promise<Response> = app.handle;
    yield* Effect.promise(async () => {
      for (const mode of ["smoke", "hourly"]) {
        const res = await handle(
          new Request("https://probe.invalid/" + mode, {
            method: "POST",
            headers: { authorization: "Bearer " + runner },
          }),
        );
        expect(await res.json()).toEqual({ ok: true, mode });
        expect(res.status).toBe(200);
      }
    });
  }).pipe(Effect.provide(Probe.memory), Effect.scoped),
);
