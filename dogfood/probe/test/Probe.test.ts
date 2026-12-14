/** A peer that accepts only the current rotating credential. Malformed
 * read results must fail closed before the probe sends a webhook. */
import { expect } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import * as Harness from "./Harness.ts";

const environmentId = "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC";
const requestId = "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC";
const deliveryId = "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC";
const slug = "abcde1234567";
const runner = "t".repeat(32),
  sender = "whsec_" + "s".repeat(32),
  key = randomBytes(32);
const opaque = () => randomBytes(32).toString("base64url");
const seed = opaque() + "." + opaque();
const client = opaque();
const source = "mcp-probe",
  destination = "mcp-sink";
const vars = {
  MCP_PROBE_ENVIRONMENT_ID: environmentId,
  MCP_PROBE_SLUG: slug,
  MCP_PROBE_ROUTING_VERSION: "1",
  MCP_PROBE_CLIENT_ID: client,
  MCP_PROBE_REFRESH_TOKEN: seed,
  MCP_PROBE_SOURCE_SECRET: sender,
  MCP_PROBE_DESTINATION_SECRET: "whsec_" + key.toString("base64"),
  MCP_PROBE_RUNNER_TOKEN: runner,
  MCP_PROBE_ENCRYPTION_KEY: opaque(),
};
const rpc = Schema.decodeUnknownSync(
  Schema.Struct({
    method: Schema.String,
    id: Schema.optionalKey(Schema.Int),
    params: Schema.optionalKey(
      Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
    ),
  }),
);
const setup = Effect.fnUntraced(function* () {
  const replies = {
    get_environment: {
      environmentId,
      ingestSlugHash: createHash("sha256").update(slug).digest("base64url"),
    },
    get_permissions: { environmentId, scopes: ["webhooks:read"] },
    list_connections: {
      environmentId,
      sources: [
        {
          source,
          destinations: [destination],
          provider: "stripe",
          mode: "enforce",
          secretSet: true,
        },
      ],
    },
    get_routing: {
      version: 1,
      connections: [{ source, destination }],
      destinations: [{ name: destination, via: "dispatch" }],
    },
    get_delivery: {
      requestId,
      deliveryId,
      destination,
      status: "delivered",
      attempts: 1,
      responseStatus: 204,
    },
    get_timeline: {
      requestId,
      held: false,
      verification: "verified",
      deliveries: [
        {
          deliveryId,
          status: "delivered",
          attempts: 1,
          history: [{ responseStatus: 204 }],
        },
      ],
    },
  };
  const state = {
    replies,
    refresh: seed,
    access: opaque(),
    exchanges: 0,
    sends: 0,
    refuse: false,
    sign: true,
    received: 0,
  };
  const app = yield* Harness.make(vars, async (request) => {
    const server = "https://durablehooks.com/mcp";
    const body = await request.text();
    if (request.url === server + "/token") {
      state.exchanges++;
      const form = new URLSearchParams(body);
      if (
        state.refuse ||
        form.get("resource") !== server ||
        form.get("client_id") !== client ||
        form.get("refresh_token") !== state.refresh
      )
        return Response.json({ error: seed }, { status: 400 });
      state.refresh = opaque() + "." + opaque();
      return Response.json({
        access_token: state.access,
        refresh_token: state.refresh,
        token_type: "Bearer",
        scope: "webhooks:read",
        expires_in: 900,
      });
    }
    if (request.url === server) {
      if (request.headers.get("authorization") !== "Bearer " + state.access)
        return new Response(null, { status: 401 });
      const { method, id, params } = rpc(JSON.parse(body));
      const reply = (result: object) =>
        Response.json({ jsonrpc: "2.0", id, result });
      if (method === "notifications/initialized")
        return new Response(null, { status: 202 });
      if (method === "initialize")
        return reply({
          protocolVersion: "2025-11-25",
          serverInfo: { name: "durablehooks" },
          capabilities: { tools: {} },
        });
      if (method === "tools/list")
        return reply({
          tools: Object.keys(replies).map((name) => ({
            name,
            annotations: { readOnlyHint: true },
          })),
        });
      const value = Object.entries(replies).find(
        ([name]) => name === params?.name,
      )?.[1];
      return reply({
        content: [{ type: "text", text: JSON.stringify(value) }],
      });
    }
    state.sends++;
    const header = request.headers.get("stripe-signature") ?? "";
    const time = /^t=(\d+),v1=/.exec(header)?.[1];
    const mac = createHmac("sha256", sender)
      .update(time + "." + body)
      .digest("hex");
    if (
      request.url !== "https://in.durablehooks.com/in/" + slug + "/" + source ||
      request.headers.has("authorization") ||
      !time ||
      header !== "t=" + time + ",v1=" + mac
    )
      return new Response(null, { status: 401 });
    const signature = createHmac("sha256", key)
      .update(deliveryId + "." + time + "." + body)
      .digest("base64");
    const sink = await handle(
      new Request("https://probe.invalid/sink", {
        method: "POST",
        body: state.sign ? body : body + " ",
        headers: {
          "webhook-id": deliveryId,
          "webhook-timestamp": time,
          "webhook-signature": "v1," + signature,
          "x-durablehooks-delivery-id": deliveryId,
          "x-durablehooks-request-id": requestId,
          "x-durablehooks-verified": "true",
        },
      }),
    );
    state.received = sink.status;
    return Response.json({ id: requestId, deliveries: [deliveryId] });
  });
  const handle: (request: Request) => Promise<Response> = app.handle;
  const run = (mode = "hourly", token = runner) =>
    Effect.promise(async () => {
      const response = await handle(
        new Request("https://probe.invalid/" + mode, {
          method: "POST",
          headers: { authorization: "Bearer " + token },
        }),
      );
      return {
        status: response.status,
        body: (await response.json()) as unknown,
      };
    });
  return { state, run, db: app.db };
});
it.live("runner auth, smoke, rotation and independently signed delivery", () =>
  Effect.gen(function* () {
    const { state, run, db } = yield* setup();
    expect((yield* run("hourly", "bad")).status).toBe(401);
    expect(state.exchanges).toBe(0);
    expect(yield* run("smoke")).toEqual({
      status: 200,
      body: { ok: true, mode: "smoke" },
    });
    expect(state.sends).toBe(0);
    const raw = JSON.stringify(yield* db.all(sql`SELECT * FROM credentials`));
    for (const value of [seed, state.refresh, state.access])
      expect(raw).not.toContain(value);
    expect(yield* run()).toEqual({
      status: 200,
      body: { ok: true, mode: "hourly" },
    });
    expect(state.exchanges).toBe(2);
    expect(state.sends).toBe(1);
    expect(state.received).toBe(204);
  }).pipe(Effect.provide(Harness.memory)),
);
it.live(
  "ambiguous failed rotations cannot disclose or retry a spent refresh token",
  () =>
    Effect.gen(function* () {
      const { run, state } = yield* setup();
      state.refuse = true;
      expect(yield* run()).toEqual({
        status: 503,
        body: { ok: false, stage: "authorization" },
      });
      expect(yield* run()).toEqual({
        status: 503,
        body: { ok: false, stage: "busy" },
      });
      expect(state.exchanges).toBe(1);
      expect(state.sends).toBe(0);
    }).pipe(Effect.provide(Harness.memory)),
);
it.live(
  "any drift in the reviewed environment, privileges or route blocks ingress",
  () =>
    Effect.gen(function* () {
      const { run, state } = yield* setup();
      const replies = state.replies;
      const original = structuredClone(replies);
      for (const change of [
        () =>
          (replies.get_environment.environmentId =
            "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
        () => (replies.get_environment.ingestSlugHash = opaque()),
        () => replies.get_permissions.scopes.push("events:publish"),
        () => replies.get_routing.version++,
        () =>
          replies.get_routing.destinations.push({
            name: "other",
            via: "dispatch",
          }),
        () => replies.list_connections.sources.splice(0),
      ]) {
        change();
        expect(yield* run()).toEqual({
          status: 503,
          body: { ok: false, stage: "isolation" },
        });
        Object.assign(replies, structuredClone(original));
      }
      expect(state.sends).toBe(0);
    }).pipe(Effect.provide(Harness.memory)),
);
it.live("MCP success needs a valid signed receipt and the same IDs", () =>
  Effect.gen(function* () {
    const { run, state } = yield* setup();
    state.sign = false;
    expect((yield* run()).body).toEqual({ ok: false, stage: "sink" });
    expect(state.received).toBe(401);
    state.sign = true;
    state.replies.get_delivery.requestId = "req_01JDK3V8Q2Z5X7W9B4N6M0R1TD";
    expect((yield* run()).body).toEqual({ ok: false, stage: "correlation" });
    state.replies.get_delivery.requestId = requestId;
    state.replies.get_timeline.verification = "unchecked";
    expect((yield* run()).body).toEqual({ ok: false, stage: "timeline" });
  }).pipe(Effect.provide(Harness.memory)),
);
