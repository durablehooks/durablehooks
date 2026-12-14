/** Hosted MCP can only name resources within the grant's environment. Every
 * read projects an explicit allowlist. A write first prepares a description
 * for the member and a deferred action. The approval path rebuilds that plan
 * from the sealed input, checking the reviewed routing version again. */
import * as DeliverySummary from "@durablehooks/api/DeliverySummary";
import * as Providers from "@durablehooks/api/Providers";
import * as TimelineSummary from "@durablehooks/api/TimelineSummary";
import { timelineOf } from "@durablehooks/api/Timeline";
import { IssueFilter } from "@durablehooks/delivery/application/IssuePage";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  RequestOrigin,
  Direction,
} from "@durablehooks/delivery/domain/RequestOrigin";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import type { Client } from "@durablehooks/environment/EnvironmentClient";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Actions from "@durablehooks/routing/domain/Actions";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { connect } from "@durablehooks/routing/domain/Connect";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import {
  DestinationName,
  Recipient,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { Publication } from "@durablehooks/routing/domain/Publication";
import {
  Subscription,
  SubscriberUrl,
  subscriptionName,
} from "@durablehooks/routing/domain/RoutingDefinition";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { RuntimeContext } from "alchemy";
import { DateTime, Effect, Option, Schema, type JsonSchema } from "effect";
import { SecureRandom } from "effect/crypto";
import { digest } from "./McpTicket.ts";
import type { Scope } from "./McpScopes.ts";

type Operation<A = unknown> = Effect.Effect<A, unknown, RuntimeContext>;
type Plan = { readonly summary: string; readonly commit: () => Operation };
type GrantTools = {
  readonly object: Client;
  readonly environmentId: EnvironmentId;
  readonly slug: string | undefined;
  readonly by: string;
  readonly scopes: readonly string[];
  readonly publicOnly: boolean;
  readonly protectedSource: string | undefined;
  readonly authorizeProvider?:
    | ((input: Providers.Intent) => Operation<typeof Providers.Approval.Type>)
    | undefined;
};
const refused = Effect.fail(
  "Operation unavailable. Check access, routing and arguments.",
);
const metadata = (
  name: string,
  description: string,
  scope: Scope,
  schema: Schema.Constraint,
) => {
  const { schema: json, definitions } = Schema.toJsonSchemaDocument(schema);
  const inputSchema: JsonSchema.JsonSchema = {
    ...json,
    additionalProperties: false,
    ...(Object.keys(definitions).length ? { $defs: definitions } : {}),
  };
  return { name, description, scope, inputSchema };
};
const read = <A>(
  name: string,
  description: string,
  input: Schema.Codec<A, unknown>,
  run: (ctx: GrantTools, args: A) => Operation,
) => ({
  info: metadata(name, description, "webhooks:read", input),
  call: (ctx: GrantTools, args: unknown) =>
    Schema.decodeUnknownEffect(input, { onExcessProperty: "error" })(args).pipe(
      Effect.flatMap((value) => run(ctx, value)),
    ),
});
const write = <A>(
  name: string,
  description: string,
  scope: Exclude<Scope, "webhooks:read">,
  input: Schema.Codec<A, unknown>,
  prepare: (
    ctx: GrantTools,
    args: A,
    routing: AppliedRouting,
  ) => Operation<Plan>,
) => ({
  info: metadata(
    name,
    description +
      " Requires confirmed=true and separate browser approval before execution.",
    scope,
    input,
  ),
  plan: (ctx: GrantTools, args: unknown, version?: number) =>
    Effect.gen(function* () {
      const value = yield* Schema.decodeUnknownEffect(input, {
        onExcessProperty: "error",
      })(args);
      const routing = yield* ctx.object.getRouting();
      if (version !== undefined && routing.version !== version)
        return yield* refused;
      const plan = yield* prepare(ctx, value, routing);
      return { ...plan, version: routing.version };
    }),
});
const empty = Schema.Record(Schema.String, Schema.Never);
const confirmed = Schema.Literal(true);
const since = Schema.optionalKey(Schema.DateTimeUtcFromString);
const deliveryQuery = Schema.Struct({
  before: Schema.optionalKey(DeliveryId),
  direction: Schema.optionalKey(Direction),
  destination: Schema.optionalKey(DestinationName),
  status: Schema.optionalKey(DeliveryStatus),
  since,
});
const requestFilters = {
  before: Schema.optionalKey(RequestId),
  deliveries: Schema.optionalKey(DeliveriesFilter),
  since,
};
const windowQuery = Schema.Struct({ window: Schema.optionalKey(Window) });
const connection = {
  source: SourceName,
  destination: DestinationName,
  url: Schema.optionalKey(SubscriberUrl),
};
const verifiedTarget = Schema.Struct({
  ...connection,
  verify: Schema.Union([PresetName, Schema.Literal("none")]),
});
const planConnection = Effect.fn("McpTools.planConnection")(function* (
  ctx: GrantTools,
  { verify, ...target }: typeof verifiedTarget.Type,
  routing: AppliedRouting,
) {
  // Never let a caller probe a stored address by testing candidate URLs.
  if (
    !safeTarget(ctx, target.url) ||
    (target.url !== undefined &&
      Object.hasOwn(routing.definition.destinations, target.destination))
  )
    return yield* refused;
  const input = { ...target, ...(verify === "none" ? {} : { verify }) };
  const change = yield* Effect.fromResult(connect(routing.definition, input));
  const preview = {
    source: target.source,
    destination: target.destination,
    verify,
    addsDestination: change.destination !== undefined,
    addsConnection: change.connection !== undefined,
  };
  return {
    preview,
    summary: `Connect ${target.source} to ${target.destination} ${target.url ? quoted(target.url) : "(existing destination)"}.\n${verify === "none" ? "No new verification. Unsigned requests may reach this destination." : "Require " + verify + " verification."}`,
    commit: () =>
      ctx.object
        .reviewedConnect(routing.version, { ...input, by: ctx.by })
        .pipe(Effect.map(({ version }) => ({ version, ...preview }))),
  };
});
const deliveryIds = Schema.Array(DeliveryId).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(20),
);
const previewReplay = Effect.fn("McpTools.previewReplay")(function* (
  object: Client,
  ids: readonly DeliveryId[],
) {
  if (new Set(ids).size !== ids.length) return yield* refused;
  return yield* Effect.forEach(
    ids,
    (id) =>
      object
        .getDelivery(id)
        .pipe(Effect.map(({ delivery }) => DeliverySummary.describe(delivery))),
    { concurrency: 4 },
  );
});
const listDeliveries = Effect.fn("McpTools.listDeliveries")(function* (
  { object }: GrantTools,
  query: typeof deliveryQuery.Type,
) {
  const { items, next } = yield* object.listDeliveries({ ...query, limit: 20 });
  return { items: items.map(DeliverySummary.describe), next };
});
const connections = Effect.fn("McpTools.connections")(function* ({
  object,
  environmentId,
  protectedSource,
}: GrantTools) {
  const { sources } = yield* object.sources();
  return {
    environmentId,
    sources: sources.map((s) => ({
      source: s.name,
      destinations: s.destinations,
      provider: s.verify?.preset?.name,
      mode: s.verify?.mode,
      secretSet: s.secret !== null,
      held: s.heldNow.count,
      tests:
        s.name === protectedSource || !s.secret
          ? []
          : Fixtures.forProvider(s.verify?.preset?.name ?? "").map(
              (f) => f.event,
            ),
    })),
  };
});
const reads = [
  read(
    "preview_connection",
    "Check a proposed connection and verification preset without saving it. Omit url for existing destinations.",
    verifiedTarget,
    (ctx, target) =>
      ctx.object.getRouting().pipe(
        Effect.flatMap((routing) => planConnection(ctx, target, routing)),
        Effect.map(({ preview }) => preview),
      ),
  ),
  read(
    "get_environment",
    "Identify the one environment selected at sign-in.",
    empty,
    ({ environmentId, slug }) =>
      slug === undefined
        ? Effect.succeed({ environmentId })
        : digest(slug).pipe(
            Effect.map((ingestSlugHash) => ({ environmentId, ingestSlugHash })),
          ),
  ),
  read(
    "get_permissions",
    "Show this app's current grant. Writes also require human approval.",
    empty,
    ({ environmentId, scopes }) => Effect.succeed({ environmentId, scopes }),
  ),
  read(
    "list_providers",
    "List webhook providers, events and defaults for browser setup.",
    empty,
    () =>
      Effect.succeed({
        providers: Providers.catalogue.map(({ name, events, defaults }) => ({
          name,
          events,
          defaults,
        })),
      }),
  ),
  read(
    "list_connections",
    "Find sources, destinations, verification, held counts and available signed sample events.",
    empty,
    connections,
  ),
  read(
    "get_routing",
    "Inspect the current routing version and source to destination connections without URLs.",
    empty,
    ({ object }) =>
      object.getRouting().pipe(
        Effect.map(({ version, definition }) => ({
          version,
          connections: definition.connections.map(
            ({ source, destination }) => ({ source, destination }),
          ),
          destinations: Object.entries(definition.destinations).map(
            ([name, d]) => ({
              name,
              via: d.via ?? "dispatch",
              events: d.events,
            }),
          ),
        })),
      ),
  ),
  read(
    "list_subscriptions",
    "List outgoing recipient.endpoint names and subscribed event types.",
    empty,
    ({ object }) =>
      object.getRouting().pipe(
        Effect.map(({ definition }) => ({
          subscriptions: Object.entries(definition.destinations).flatMap(
            ([destination, d]) =>
              d.events ? [{ destination, events: d.events }] : [],
          ),
        })),
      ),
  ),
  read(
    "list_outgoing_events",
    "Locate outgoing events by recipient or delivery state, including those without subscribers. Pass next as before.",
    Schema.Struct({
      ...requestFilters,
      recipient: Schema.optionalKey(Recipient),
    }),
    ({ object }, { recipient, ...query }) =>
      object
        .listRequests({
          ...query,
          limit: 20,
          origin: "outgoing",
          source: recipient === undefined ? undefined : "@" + recipient,
        })
        .pipe(
          Effect.map(({ items, next }) => ({
            items: items.map(({ id, source, eventType, deliveries }) => ({
              requestId: id,
              recipient: source?.slice(1),
              type: eventType,
              deliveries,
            })),
            next,
          })),
        ),
  ),
  read(
    "search_requests",
    "Find webhooks by source, origin, verification, delivery state and ISO timestamp. Pass next as before. Use get_timeline to investigate.",
    Schema.Struct({
      ...requestFilters,
      source: Schema.optionalKey(SourceName),
      origin: Schema.optionalKey(RequestOrigin),
      verification: Schema.optionalKey(VerificationFilter),
    }),
    ({ object }, query) =>
      object.listRequests({ ...query, limit: 20 }).pipe(
        Effect.map(({ items, next }) => ({
          items: items.map((r) => ({
            requestId: r.id,
            source: r.source,
            receivedAt: DateTime.formatIso(r.receivedAt),
            test: r.test,
            held: r.held,
            verification: r.verification?.status ?? null,
            deliveries: r.deliveries,
          })),
          next,
        })),
      ),
  ),
  read(
    "list_deliveries",
    "List recent delivery outcomes and request IDs. Pass next as before.",
    deliveryQuery,
    listDeliveries,
  ),
  read(
    "search_deliveries",
    "Filter by status, destination, direction and ISO creation time. Pass next as before.",
    deliveryQuery,
    listDeliveries,
  ),
  read(
    "get_delivery",
    "Read one delivery's status, attempt count and latest response status.",
    Schema.Struct({ deliveryId: DeliveryId }),
    ({ object }, { deliveryId }) =>
      object
        .getDelivery(deliveryId)
        .pipe(Effect.map(({ delivery }) => DeliverySummary.describe(delivery))),
  ),
  read(
    "get_timeline",
    "Trace verification and every delivery lane, including HTTP attempt status and duration.",
    Schema.Struct({ requestId: RequestId }),
    ({ object }, { requestId }) =>
      object
        .requestTimeline(requestId)
        .pipe(Effect.flatMap(timelineOf), Effect.map(TimelineSummary.describe)),
  ),
  read(
    "list_issues",
    "Group failures by destination and kind. Defaults to live issues. Pass next as before.",
    Schema.Struct({
      state: Schema.optionalKey(IssueFilter),
      before: Schema.optionalKey(IssueId),
    }),
    ({ object }, { state, before }) =>
      object.listIssues({ limit: 20, state: state ?? "live", before }).pipe(
        Effect.map(({ items, next, live }) => ({
          live,
          next,
          items: items.map((i) => ({
            issueId: i.id,
            state: i.state,
            destination: i.destination,
            kind: i.kind,
            firstSeenAt: DateTime.formatIso(i.firstSeenAt),
            lastSeenAt: DateTime.formatIso(i.lastSeenAt),
            attemptsFailed: i.attemptsFailed,
            deliveriesAffected: i.deliveriesAffected,
            deliveryId: i.last.deliveryId,
            requestId: i.last.requestId,
          })),
        })),
      ),
  ),
  read(
    "get_delivery_metrics",
    "Compare traffic with the prior window, held requests, successes, failures, retries and latency. Defaults to 24h.",
    windowQuery,
    ({ object }, { window }) =>
      object.activity(window ?? "24h").pipe(
        Effect.map((a) => ({
          window: a.window,
          from: DateTime.formatIso(a.from),
          until: DateTime.formatIso(a.until),
          received: a.received,
          receivedBefore: a.receivedBefore,
          held: a.held,
          delivered: a.delivered,
          failed: a.failed,
          stillFailed: a.stillFailed,
          stillFailedMore: a.stillFailedMore,
          pending: a.pending,
          retried: a.retried,
          responseMillis: a.responseMillis,
        })),
      ),
  ),
  read(
    "get_destination_health",
    "Find endpoints with failures or pending retries in the selected window.",
    Schema.Struct({
      ...windowQuery.fields,
      destination: Schema.optionalKey(DestinationName),
    }),
    ({ object }, { window, destination }) =>
      object.activity(window ?? "24h").pipe(
        Effect.map((a) => ({
          window: a.window,
          retryingMore: a.retryingMore,
          destinations: a.destinations
            .filter((d) => !destination || d.destination === destination)
            .map(
              ({
                destination,
                delivered,
                failed,
                stillFailed,
                pending,
                retrying,
              }) => ({
                destination,
                delivered,
                failed,
                stillFailed,
                pending,
                retrying,
              }),
            ),
        })),
      ),
  ),
  read(
    "preview_replay",
    "Review one to twenty exact delivery IDs, statuses and destinations without replaying.",
    Schema.Struct({ deliveryIds }),
    ({ object }, { deliveryIds }) =>
      previewReplay(object, deliveryIds).pipe(
        Effect.map((items) => ({
          items,
          warning: "Replays can repeat external side effects.",
        })),
      ),
  ),
];

// The member reviews the action's exact names and submitted content in a
// private browser. Payload text stays quoted, including direction controls.
const quoted = (data: unknown) =>
  JSON.stringify(data).replace(
    /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
const destinations = (targets: readonly { destination: string }[]) =>
  targets.map((t) => t.destination).join(", ") || "(no destinations)";
const safeTarget = (ctx: GrantTools, url: string | undefined) =>
  url === undefined ||
  (!Actions.internal(url) &&
    (!ctx.publicOnly || Option.isNone(DestinationAddress.refusal(url))));
const replay = Effect.fn("McpTools.replay")(function* (
  { object, by }: GrantTools,
  ids: readonly DeliveryId[],
  routing: AppliedRouting,
) {
  const items = yield* previewReplay(object, ids);
  return {
    summary:
      `Replay ${items.length} deliveries. This can repeat business actions. Routing at dispatch determines the final address.\n` +
      items
        .map((d) => `${d.deliveryId} → ${d.destination} (${d.status})`)
        .join("\n"),
    commit: () =>
      Effect.forEach(ids, (id) =>
        Effect.gen(function* () {
          // Each replay rechecks the version inside the environment.
          const delivery = yield* object.reviewedReplay(
            routing.version,
            id,
            by,
          );
          return { deliveryId: delivery.id, accepted: true };
        }),
      ).pipe(Effect.map((items) => ({ items }))),
  };
});
const sendTest = Effect.fn("McpTools.sendTest")(function* (
  { object, protectedSource }: GrantTools,
  source: SourceName,
  routing: AppliedRouting,
  input: { event: string } | { body: string },
) {
  if (source === protectedSource) return yield* refused;
  const targets = routing.definition.targetsFor(source);
  if (!targets.length) return yield* refused;
  const sample = Effect.gen(function* () {
    if ("body" in input)
      return {
        body: input.body,
        headers: { "content-type": "application/json" },
      };
    const overview = (yield* object.sources()).sources.find(
      (s) => s.name === source,
    );
    const fixture = Fixtures.find(
      overview?.verify?.preset?.name ?? "",
      input.event,
    );
    if (Option.isNone(fixture) || !overview?.secret) return yield* refused;
    return yield* Fixtures.build(fixture.value).pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
  });
  const { headers, body } = yield* sample;
  return {
    summary: `Send a test from ${source} to ${destinations(targets)}. Real handlers may act.\n${"event" in input ? "Generated sample " + quoted(input.event) : "Custom body " + quoted(body)}`,
    commit: () =>
      object
        .reviewedTestEvent(routing.version, {
          source,
          headers,
          body: new TextEncoder().encode(body),
          fault: null,
        })
        .pipe(
          Effect.map((r) => ({
            requestId: r.request.id,
            held: r.held,
            deliveries: r.deliveries,
          })),
        ),
  };
});
const writes = [
  write(
    "replay_delivery",
    "Propose another attempt of one delivery. May duplicate side effects. Acceptance only.",
    "deliveries:replay",
    Schema.Struct({ deliveryId: DeliveryId, confirmed }),
    (ctx, { deliveryId }, routing) => replay(ctx, [deliveryId], routing),
  ),
  write(
    "replay_deliveries",
    "Propose replay of two to twenty distinct delivery IDs. Preview first. Partial completion is possible.",
    "deliveries:replay-bulk",
    Schema.Struct({
      deliveryIds: deliveryIds.check(Schema.isMinLength(2)),
      confirmed,
    }),
    (ctx, { deliveryIds }, routing) => replay(ctx, deliveryIds, routing),
  ),
  write(
    "test_connection",
    "Propose a signed sample event from list_connections to every connected destination.",
    "tests:send",
    Schema.Struct({
      source: SourceName,
      event: Schema.NonEmptyString,
      confirmed,
    }),
    (ctx, { source, event }, routing) =>
      sendTest(ctx, source, routing, { event }),
  ),
  write(
    "test_custom",
    "Propose a custom synthetic test body for this source. Do not include secrets or captured payloads.",
    "tests:custom",
    Schema.Struct({ source: SourceName, body: Schema.String, confirmed }),
    (ctx, { source, body }, routing) =>
      sendTest(ctx, source, routing, { body }),
  ),
  write(
    "publish_event",
    "Propose a real outgoing event. Use a stable id for one business operation. Never include secrets.",
    "events:publish",
    Schema.Struct({ ...Publication.fields, confirmed }),
    (ctx, { confirmed: _, ...event }, routing) =>
      Effect.succeed({
        summary: `Publish a real event to ${destinations(routing.definition.subscribers(event.recipient, event.type))}.\n${quoted(event)}`,
        commit: () =>
          ctx.object.reviewedPublish(routing.version, event).pipe(
            Effect.map((r) => ({
              requestId: r.request.id,
              duplicate: r.duplicate === "same",
              deliveries: r.deliveries,
            })),
          ),
      }),
  ),
  write(
    "subscribe_endpoint",
    "Propose adding a recipient endpoint for future events, without replacing one. Use a credential-free HTTPS URL.",
    "subscriptions:write",
    Schema.Struct({ ...Subscription.fields, confirmed }),
    (ctx, { confirmed: _, ...subscription }, routing) => {
      const name = subscriptionName(subscription);
      if (
        !safeTarget(ctx, subscription.url) ||
        routing.definition.destinations[name]
      )
        return refused;
      return Effect.succeed({
        summary: `Subscribe ${name} to ${subscription.events.join(", ")} at ${quoted(subscription.url)}. Future matching events will be sent there.`,
        commit: () =>
          ctx.object
            .reviewedSubscribe(routing.version, subscription, ctx.by)
            .pipe(
              Effect.map(({ version }) => ({ version, destination: name })),
            ),
      });
    },
  ),
  write(
    "connect_custom",
    "Propose routing a source to a named destination. Choose the verification preset, or explicitly none. Never include credentials.",
    "connections:write",
    Schema.Struct({ ...verifiedTarget.fields, confirmed }),
    (ctx, { confirmed: _, ...target }, routing) =>
      planConnection(ctx, target, routing),
  ),
  write(
    "connect_provider",
    "Prepare a verified GitHub or Polar route for manual provider setup. Omit url for an existing destination. Set the secret outside chat. Use authorize_provider for browser registration.",
    "connections:write",
    Schema.Struct({ ...connection, provider: Providers.Provider, confirmed }),
    (ctx, { confirmed: _, provider, ...target }, routing) =>
      planConnection(ctx, { ...target, verify: provider }, routing),
  ),
  write(
    "authorize_provider",
    "Propose a GitHub or Polar webhook. The user must also approve at the provider. Never request a token.",
    "connections:write",
    Schema.Struct({
      ...connection,
      provider: Providers.Provider,
      repository: Providers.Intent.fields.repository,
      sandbox: Providers.Intent.fields.sandbox,
      events: Providers.Intent.fields.events,
      confirmed,
    }),
    (ctx, { confirmed: _, ...intent }, routing) =>
      Effect.gen(function* () {
        const authorize = ctx.authorizeProvider;
        if (
          !authorize ||
          !safeTarget(ctx, intent.url) ||
          (intent.url !== undefined &&
            Object.hasOwn(
              routing.definition.destinations,
              intent.destination,
            )) ||
          Providers.problem(intent, true)
        )
          return yield* refused;
        yield* Effect.fromResult(
          connect(routing.definition, {
            ...intent,
            verify: intent.provider,
            exclusive: true,
          }),
        );
        return {
          summary: `Start ${intent.provider} approval with verification enabled. Events ${(intent.events ?? Providers.providers[intent.provider].defaults).join(", ")}.\n${quoted(intent)}`,
          commit: () => authorize(intent),
        };
      }),
  ),
];
const tools = [...reads, ...writes].map((t) => t.info);
export const knownTool = (name: string) => tools.some((t) => t.name === name);
export const make = (
  object: Client,
  environmentId: EnvironmentId,
  by: string,
  publicOnly: boolean,
  protectedSource: string | undefined,
  authorizeProvider?: GrantTools["authorizeProvider"],
  scopes: readonly string[] = ["webhooks:read"],
  slug?: string,
) => {
  const ctx = {
    slug,
    object,
    environmentId,
    by,
    publicOnly,
    protectedSource,
    authorizeProvider,
    scopes,
  };
  const allowed = (name: string) => (tool: { info: (typeof tools)[number] }) =>
    tool.info.name === name && scopes.includes(tool.info.scope);
  const plan = (name: string, args: unknown, version?: number) =>
    writes.find(allowed(name))?.plan(ctx, args, version) ?? refused;
  return {
    tools: tools.filter((t) => scopes.includes(t.scope)),
    read: (name: string, args: unknown) =>
      (reads.find(allowed(name))?.call(ctx, args) ?? refused).pipe(
        Effect.provide(RuntimeContext.phantom),
      ),
    preview: (name: string, args: unknown) =>
      plan(name, args).pipe(
        Effect.map(({ version, summary }) => ({ version, summary })),
        Effect.provide(RuntimeContext.phantom),
      ),
    execute: (name: string, args: unknown, version: number) =>
      plan(name, args, version).pipe(
        Effect.flatMap(({ commit }) => commit()),
        Effect.provide(RuntimeContext.phantom),
      ),
  };
};
