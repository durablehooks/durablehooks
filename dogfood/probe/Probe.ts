/** A public, read-only MCP client. Only the scheduled check posts a signed
 * synthetic event, after pinning the environment, address and reviewed route.
 * The ingress acknowledgement, this sink and MCP must agree on both IDs. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { DateTime, Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest as Request } from "effect/http";
import { opaque, refresh, stripe, type Settings } from "./Settings.ts";
import { digest, type Store } from "./Store.ts";

const server = "https://durablehooks.com/mcp";
const version = "2025-11-25";
const source = "mcp-probe",
  destination = "mcp-sink";
export const requestId = PrefixedId.prefix("req").schema;
export const deliveryId = PrefixedId.prefix("dlv").schema;
const tokens = Schema.Struct({
  access_token: Schema.RedactedFromValue(opaque),
  refresh_token: Schema.RedactedFromValue(refresh),
  token_type: Schema.Literal("Bearer"),
  scope: Schema.Literal("webhooks:read"),
  expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 900 })),
});
const tools = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      annotations: Schema.Struct({ readOnlyHint: Schema.Literal(true) }),
    }),
  ),
});
const required = [
  "get_environment",
  "get_permissions",
  "list_connections",
  "get_routing",
  "get_delivery",
  "get_timeline",
];
const environment = Schema.Struct({
  environmentId: EnvironmentId,
  ingestSlugHash: opaque,
});
const permissions = Schema.Struct({
  environmentId: EnvironmentId,
  scopes: Schema.Tuple([Schema.Literal("webhooks:read")]),
});
const routing = Schema.Struct({
  version: Schema.Int,
  connections: Schema.Tuple([
    Schema.Struct({
      source: Schema.Literal(source),
      destination: Schema.Literal(destination),
    }),
  ]),
  destinations: Schema.Tuple([
    Schema.Struct({
      name: Schema.Literal(destination),
      via: Schema.Literal("dispatch"),
      events: Schema.optionalKey(Schema.Never),
    }),
  ]),
});
const connections = Schema.Struct({
  environmentId: EnvironmentId,
  sources: Schema.Tuple([
    Schema.Struct({
      source: Schema.Literal(source),
      destinations: Schema.Tuple([Schema.Literal(destination)]),
      provider: Schema.Literal("stripe"),
      mode: Schema.Literal("enforce"),
      secretSet: Schema.Literal(true),
    }),
  ]),
});
const receipt = Schema.Struct({
  id: requestId,
  deliveries: Schema.Tuple([deliveryId]),
});
const delivery = Schema.Struct({
  requestId,
  deliveryId,
  destination: Schema.Literal(destination),
  status: Schema.String,
  responseStatus: Schema.NullOr(Schema.Int),
  attempts: Schema.Int,
});
const timeline = Schema.Struct({
  requestId,
  held: Schema.Literal(false),
  verification: Schema.Literal("verified"),
  deliveries: Schema.Tuple([
    Schema.Struct({
      deliveryId,
      status: Schema.Literal("delivered"),
      attempts: Schema.Int,
      history: Schema.Array(
        Schema.Struct({ responseStatus: Schema.NullOr(Schema.Int) }),
      ),
    }),
  ]),
});
const response = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Int,
  result: Schema.Unknown,
  error: Schema.optionalKey(Schema.Never),
});
const text = Schema.Struct({
  content: Schema.Tuple([
    Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  ]),
  isError: Schema.optionalKey(Schema.Literal(false)),
});
const initialized = Schema.Struct({
  protocolVersion: Schema.Literal(version),
  serverInfo: Schema.Struct({ name: Schema.Literal("durablehooks") }),
  capabilities: Schema.Struct({ tools: Schema.Unknown }),
});

const post = Effect.fn("Probe.post")(function* (
  request: Request.HttpClientRequest,
) {
  const result = yield* (yield* HttpClient.HttpClient).execute(request);
  if (result.status !== 200) return yield* Effect.fail("unexpected status");
  return yield* result.json;
});
const connect = Effect.fn("Probe.connect")(function* (
  access: Redacted.Redacted<string>,
) {
  const base = Request.post(server).pipe(
    Request.bearerToken(access),
    Request.setHeaders({
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
    }),
  );
  const make = (body: object) =>
    Request.bodyText(
      base,
      JSON.stringify({ jsonrpc: "2.0", ...body }),
      "application/json",
    );
  let next = 1;
  const rpc = Effect.fn("Probe.rpc")(function* (
    method: string,
    params: object,
  ) {
    const id = next++;
    const result = yield* Schema.decodeUnknownEffect(response)(
      yield* post(make({ id, method, params })),
    );
    if (result.id !== id) return yield* Effect.fail("uncorrelated response");
    return result.result;
  });
  yield* Schema.decodeUnknownEffect(initialized)(
    yield* rpc("initialize", {
      protocolVersion: version,
      capabilities: {},
      clientInfo: { name: "durablehooks-probe", version: "1" },
    }),
  );
  const ack = yield* (yield* HttpClient.HttpClient).execute(
    make({ method: "notifications/initialized" }),
  );
  if (ack.status !== 202) return yield* Effect.fail("initialization failed");
  const list = yield* Schema.decodeUnknownEffect(tools)(
    yield* rpc("tools/list", {}),
  );
  if (!required.every((name) => list.tools.some((t) => t.name === name)))
    return yield* Effect.fail("missing tool");
  return <A>(
    name: string,
    schema: Schema.Codec<A, unknown>,
    args: object = {},
  ) =>
    rpc("tools/call", { name, arguments: args }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(text)),
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
          result.content[0].text,
        ),
      ),
    );
});
const preflight = Effect.fn("Probe.preflight")(function* (
  settings: Settings,
  call: Effect.Success<ReturnType<typeof connect>>,
) {
  const selected = yield* call("get_environment", environment);
  if (
    selected.environmentId !== settings.environmentId ||
    selected.ingestSlugHash !==
      (yield* digest(Redacted.value(settings.address)))
  )
    return yield* Effect.fail("wrong environment");
  if (
    (yield* call("get_permissions", permissions)).environmentId !==
    settings.environmentId
  )
    return yield* Effect.fail("wrong grant");
  if (
    (yield* call("list_connections", connections)).environmentId !==
    settings.environmentId
  )
    return yield* Effect.fail("wrong source");
  if ((yield* call("get_routing", routing)).version !== settings.version)
    return yield* Effect.fail("routing changed");
});

const send = Effect.fn("Probe.send")(function* (
  settings: Settings,
  store: Store,
) {
  const event = "evt_" + crypto.randomUUID();
  const body = JSON.stringify({
    id: event,
    object: "event",
    type: "invoice.paid",
    livemode: false,
    data: { object: { id: "in_probe", object: "invoice", amount_paid: 0 } },
  });
  const signed = yield* Option.getOrThrow(stripe.sign)(
    { headers: {}, body: new TextEncoder().encode(body) },
    [settings.sender],
    yield* DateTime.now,
  );
  yield* store.expectEvent(event);
  const request = Request.post(
    "https://in.durablehooks.com/in/" +
      Redacted.value(settings.address) +
      "/" +
      source,
  ).pipe(
    Request.setHeaders(signed),
    Request.bodyText(body, "application/json"),
  );
  const { id, deliveries } = yield* Schema.decodeUnknownEffect(receipt)(
    yield* post(request),
  );
  return { event, id, deliveryId: deliveries[0] };
});

const check = Effect.fn("Probe.check")(function* (
  settings: Settings,
  store: Store,
  mode: "smoke" | "hourly",
  access: Redacted.Redacted<string>,
) {
  const call = yield* connect(access).pipe(
    Effect.mapError(() => "discovery" as const),
  );
  yield* preflight(settings, call).pipe(
    Effect.mapError(() => "isolation" as const),
  );
  if (mode === "smoke") return;
  const ack = yield* send(settings, store).pipe(
    Effect.mapError(() => "ingest" as const),
  );
  for (let i = 0; i < 12; i++) {
    const item = yield* call("get_delivery", delivery, {
      deliveryId: ack.deliveryId,
    }).pipe(Effect.mapError(() => "delivery" as const));
    if (item.requestId !== ack.id || item.deliveryId !== ack.deliveryId)
      return yield* Effect.fail("correlation" as const);
    if (item.status === "delivered") {
      if (item.responseStatus !== 204 || item.attempts < 1)
        return yield* Effect.fail("delivery" as const);
      if (
        !(yield* store
          .matches(ack.event, ack.id, ack.deliveryId)
          .pipe(Effect.mapError(() => "sink" as const)))
      )
        return yield* Effect.fail("sink" as const);
      const summary = yield* call("get_timeline", timeline, {
        requestId: ack.id,
      }).pipe(Effect.mapError(() => "timeline" as const));
      const [lane] = summary.deliveries;
      if (
        summary.requestId !== ack.id ||
        lane.deliveryId !== ack.deliveryId ||
        lane.attempts !== item.attempts ||
        !lane.history.some((attempt) => attempt.responseStatus === 204)
      )
        return yield* Effect.fail("timeline" as const);
      return;
    }
    if (item.status !== "pending" || i === 11) break;
    yield* Effect.sleep("1 second");
  }
  return yield* Effect.fail("delivery" as const);
});

export const run = Effect.fn("Probe.run")(function* (
  settings: Settings,
  store: Store,
  mode: "smoke" | "hourly",
) {
  const claim = yield* store
    .claim(settings)
    .pipe(
      Effect.mapError((error) =>
        error === "busy" ? ("busy" as const) : ("storage" as const),
      ),
    );
  const request = Request.post(server + "/token").pipe(
    Request.bodyUrlParams({
      grant_type: "refresh_token",
      resource: server,
      client_id: Redacted.value(settings.client),
      refresh_token: Redacted.value(claim.token),
    }),
  );
  const next = yield* post(request).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(tokens)),
    Effect.mapError(() => "authorization" as const),
  );
  const release = yield* claim
    .save(next.refresh_token)
    .pipe(Effect.mapError(() => "storage" as const));
  yield* check(settings, store, mode, next.access_token).pipe(
    Effect.ensuring(release.pipe(Effect.ignore)),
  );
});
