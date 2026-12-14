/** A stdio server bound to one dh environment. Only expose setup and delivery
 * summaries. In particular, never offer raw requests, responses, keys or tokens. */
import { ConnectTarget } from "@durablehooks/api/Connections";
import {
  Approval,
  Intent,
  Catalogue,
  ConnectionResult,
  Setup,
} from "@durablehooks/api/Providers";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as TimelineSummary from "@durablehooks/api/TimelineSummary";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { DeliveryCounts } from "@durablehooks/delivery/domain/DeliveryCounts";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import { Publication } from "@durablehooks/routing/domain/Publication";
import { SourceName, Recipient } from "@durablehooks/routing/domain/Names";
import {
  Console,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  Schema,
} from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import * as NextCommand from "../NextCommand.ts";
import * as DeliveryResult from "@durablehooks/api/DeliverySummary";
import * as DevelopmentTools from "../DevelopmentTools.ts";
import { Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";
import {
  clientFor,
  dh,
  environmentOf,
  sessionEnded,
  target,
  tokenOf,
  whereLine,
} from "../Dh.ts";
import { version } from "../Version.ts";
import {
  connectError,
  noCheck,
  setupInput,
  Verification,
} from "./Connections.ts";

const tools = Toolkit.make(
  Tool.make("list_subscriptions", {
    parameters: Tool.EmptyParams,
    success: Schema.Struct({
      environmentId: EnvironmentId,
      subscriptions: Schema.Array(
        Schema.Struct({
          destination: Schema.String,
          events: Schema.Array(Schema.String),
        }),
      ),
    }),
    failure: Schema.String,
    description:
      "List outgoing recipient.endpoint names and subscribed event types without URLs or keys.",
  }).annotate(Tool.Readonly, true),
  Tool.make("subscribe_endpoint", {
    description:
      "Add one recipient.endpoint for future events without replacing routing. Requires --allow-subscribe and explicit approval of the environment, URL and events. Never include secrets in URLs. Verify with list_subscriptions.",
    parameters: Schema.Struct({
      ...Subscription.fields,
      confirmed: Schema.Literal(true),
    }),
    success: Schema.Struct({ destination: Schema.String, version: Schema.Int }),
    failure: Schema.String,
  }),
  Tool.make("list_outgoing_events", {
    description:
      "Find published events, including those with no subscribers. Filter by recipient or deliveries (failed, pending, none). Use requestId with get_timeline, then get_delivery before considering a replay.",
    parameters: Schema.Struct({
      recipient: Schema.optionalKey(Recipient),
      deliveries: Schema.optionalKey(DeliveriesFilter),
      before: Schema.optionalKey(RequestId),
    }),
    success: Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          requestId: RequestId,
          recipient: Schema.String,
          type: Schema.NullOr(Schema.String),
          deliveries: DeliveryCounts,
        }),
      ),
      next: Schema.NullOr(RequestId),
    }),
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("publish_event", {
    description:
      "Check list_subscriptions first. Requires --allow-publish and explicit approval of environment, recipient, event and data. Retry uncertainty with identical id and body. Empty deliveries means no match. Check receipt id with get_timeline.",
    parameters: Schema.Struct({
      ...Publication.fields,
      confirmed: Schema.Literal(true),
    }),
    success: Schema.Struct({
      id: RequestId,
      duplicate: Schema.Boolean,
      deliveries: Schema.Array(DeliveryId),
    }),
    failure: Schema.String,
  }),
  Tool.make("list_deliveries", {
    description:
      "List recent delivery outcomes and their request IDs for get_timeline. No URLs, headers or payloads.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ items: Schema.Array(DeliveryResult.Result) }),
    failure: Schema.String,
  }).annotate(Tool.Readonly, true),
  Tool.make("replay_delivery", {
    description:
      "Replay one delivery only after explicit approval. May duplicate side effects. Returns acceptance only. Check status with get_delivery and confirm the effect in your handler.",
    parameters: Schema.Struct({
      deliveryId: DeliveryId,
      confirmed: Schema.Literal(true),
    }),
    success: Schema.Struct({
      deliveryId: DeliveryId,
      accepted: Schema.Literal(true),
    }),
    failure: Schema.String,
  }),
  Tool.make("test_custom", {
    description:
      "Send a custom test body to the source's real destinations. Confirm targets first.",
    parameters: Schema.Struct({
      source: SourceName,
      body: Schema.String,
      confirmed: Schema.Literal(true),
    }),
    success: Schema.Struct({
      id: Schema.String,
      held: Schema.Boolean,
      deliveries: Schema.Array(DeliveryId),
    }),
    failure: Schema.String,
  }),
  Tool.make("list_providers", {
    failure: Schema.String,
    success: Schema.Struct({
      environmentId: EnvironmentId,
      providers: Catalogue,
    }),
    description:
      "Discover supported webhook providers, events, permissions and setup instructions.",
    parameters: Tool.EmptyParams,
  }).annotate(Tool.Readonly, true),
  Tool.make("list_connections", {
    failure: Schema.String,
    success: Schema.Struct({
      environmentId: EnvironmentId,
      sources: Schema.Array(
        Schema.Struct({
          source: Schema.String,
          destinations: Schema.Array(Schema.String),
          provider: Schema.optional(Schema.String),
          mode: Schema.optional(Schema.String),
          secretSet: Schema.Boolean,
          held: Schema.Number,
          tests: Schema.Array(Schema.String),
        }),
      ),
    }),
    description:
      "List this environment's sources, destinations, verification, held counts and available test events.",
    parameters: Tool.EmptyParams,
  }).annotate(Tool.Readonly, true),
  Tool.make("authorize_provider", {
    parameters: Intent,
    success: Approval,
    failure: Schema.String,
    description:
      "Preferred setup for Polar and GitHub. Return a short-lived approval URL for the user to open in their signed-in browser. GitHub needs repository as owner/repo. Polar needs sandbox true or false. After approval call list_connections, then test_connection. Never request a provider credential.",
  }),
  Tool.make("connect_provider", {
    failure: Schema.String,
    success: Schema.Struct({
      ...ConnectionResult.fields,
      next: Schema.optionalKey(Schema.String),
    }),
    description:
      "Use authorize_provider for browser sign-in. For manual or unattended setup create a verified source. Omit url for an existing destination. By default return manual setup steps. With explicit approval register=true creates a remote webhook using a preconfigured provider token. Supply repository (owner/repo) for GitHub or sandbox (true or false) for Polar. Never ask for credentials in chat.",
    parameters: Schema.Struct({
      ...ConnectTarget.fields,
      provider: Setup.fields.provider,
      repository: Setup.fields.repository,
      sandbox: Setup.fields.sandbox,
      events: Setup.fields.events,
      register: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  Tool.make("connect_custom", {
    failure: Schema.String,
    success: Schema.Struct({
      environmentId: EnvironmentId,
      version: Schema.Number,
      verify: Verification,
      next: Schema.optionalKey(Schema.String),
    }),
    description:
      "Route a source to a new URL or existing destination. Give verify, the sender's signing preset, to hold webhooks unless they carry a valid signature; a new source is held entirely until its secret is set. A source already routed must already enforce that preset, or this is refused. Only choose none with explicit permission to add no check. It preserves existing checks. The app must authenticate unchecked senders. Use connect_provider for Polar or GitHub. Never ask for a signing secret in chat.",
    parameters: Schema.Struct({
      ...ConnectTarget.fields,
      verify: Verification,
    }),
  }),
  Tool.make("test_connection", {
    failure: Schema.String,
    success: Schema.Struct({
      id: Schema.String,
      held: Schema.Boolean,
      verification: Schema.optional(Schema.String),
      deliveries: Schema.Array(Schema.String),
    }),
    description:
      "Send one signed example to all destinations on a source. Use an event from list_connections.",
    parameters: Schema.Struct({ source: SourceName, event: Schema.String }),
  }),
  Tool.make("get_timeline", {
    failure: Schema.String,
    success: TimelineSummary.Summary,
    description:
      "Inspect verification, delivery states and HTTP attempt history by request ID. No URLs, headers or payloads.",
    parameters: Schema.Struct({ requestId: RequestId }),
  }).annotate(Tool.Readonly, true),
  Tool.make("get_delivery", {
    failure: Schema.String,
    success: DeliveryResult.Result,
    description:
      "Check the status, attempt count and latest recorded outcome by delivery ID. For individual attempts, pass the returned requestId to get_timeline.",
    parameters: Schema.Struct({ deliveryId: DeliveryId }),
  }).annotate(Tool.Readonly, true),
);
const safeError = (error: unknown) => {
  if (Predicate.isTagged(error, "EventConflict"))
    return "This event ID already has different content. Retrieve the original event or use a new ID for a new event.";
  // DestinationExists includes the existing URL, which may contain a key.
  if (Predicate.isTagged(error, "DestinationExists"))
    return "This destination already points elsewhere. Choose a new name or omit the URL to reuse it.";
  if (
    Predicate.isTagged(error, "InvalidDestination") &&
    Predicate.hasProperty(error, "kind") &&
    error.kind === "this-machine"
  )
    return "Use the developer's local environment with via set to listen and run dh listen, or supply a public URL.";
  if (Predicate.isTagged(error, "DestinationNotFound"))
    return "Provide a URL for a new destination.";

  if (
    Predicate.isTagged(error, "SetupError") ||
    Predicate.isTagged(error, "SourceExists") ||
    Predicate.isTagged(error, "InvalidDestination") ||
    Predicate.isTagged(error, "InvalidConnection")
  ) {
    if (
      Predicate.hasProperty(error, "message") &&
      typeof error.message === "string"
    )
      return error.message;
  }
  return "Request failed. Check dh authentication, environment and input.";
};
export const mcp = Command.make(
  "mcp",
  {
    allowCustomTest: Flag.Boolean("allow-custom-test").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Allow custom test bodies to reach managed destinations with real side effects.",
      ),
    ),
    allowSubscribe: Flag.Boolean("allow-subscribe").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Allow adding subscriber endpoints for future events.",
      ),
    ),
    allowPublish: Flag.Boolean("allow-publish").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Allow real events to reach subscribed destinations.",
      ),
    ),
    allowReplay: Flag.Boolean("allow-replay").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Allow replay of managed deliveries. This can repeat real side effects.",
      ),
    ),
    dev: Flag.Boolean("dev").pipe(
      Flag.withDescription(
        "Local simulation tools only, using this project’s dh dev session",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({
    dev,
    allowReplay,
    allowCustomTest,
    allowPublish,
    allowSubscribe,
  }) {
    if (dev)
      return yield* Layer.launch(
        McpServer.layerStdio({
          name: "durablehooks-dev",
          version,
          protocols: [
            McpProtocol.v2025_11_25,
            McpProtocol.v2025_06_18,
            McpProtocol.v2025_03_26,
            McpProtocol.v2024_11_05,
          ],
          onStdinEnd: "drain",
          registrations: DevelopmentTools.registrations,
        }),
      ).pipe(Effect.provideService(Logger.LogToStderr, true), Effect.orDie);
    const where = yield* target;
    const apiUrl = where.api.url;
    const api = yield* clientFor(apiUrl, tokenOf(where.credential));
    const environmentId = yield* environmentOf(where);
    const next = NextCommand.forEnvironment(environmentId, yield* dh);
    const secretHint = (source: string) => {
      const command = next.setSecret(source);
      return (
        (command === undefined
          ? next.manual
          : `If the secret is missing, run ${command} in a terminal.`) +
        " Never paste a signing secret into chat."
      );
    };
    const onMachine =
      "Before sending, have the developer load the destination signing secret privately from Connections if their app verifies Durablehooks signatures, then run dh listen in this environment.";
    const changed = Console.error(whereLine(apiUrl, environmentId));
    const params = { environmentId };
    const sources = api.sources.list({ params });
    const handlers = tools.toLayer({
      list_subscriptions: () =>
        api.routing.get({ params }).pipe(
          Effect.map(({ definition }) => ({
            environmentId,
            subscriptions: Object.entries(definition.destinations).flatMap(
              ([destination, d]) =>
                d.events ? [{ destination, events: d.events }] : [],
            ),
          })),
          Effect.mapError(safeError),
        ),
      subscribe_endpoint: ({ recipient, endpoint, url, events }) =>
        !allowSubscribe
          ? Effect.fail(
              "Subscription changes disabled. Start dh mcp with --allow-subscribe to opt in.",
            )
          : api.routing
              .subscribe({
                params,
                payload: { recipient, endpoint, url, events },
              })
              .pipe(
                Effect.tap(() => changed),
                Effect.mapError((error) =>
                  Predicate.isTagged(error, "DestinationExists")
                    ? "That endpoint already exists. Check list_subscriptions or choose a new name."
                    : "Could not subscribe. Check environment access, event types and the public HTTPS URL.",
                ),
              ),
      list_outgoing_events: ({ recipient, deliveries, before }) =>
        api.requests
          .list({
            params,
            query: {
              origin: "outgoing",
              limit: 20,
              before,
              deliveries,
              source: recipient === undefined ? undefined : "@" + recipient,
            },
          })
          .pipe(
            Effect.map(({ items, next }) => ({
              items: items.map((item) => ({
                requestId: item.id,
                recipient: item.source?.slice(1) ?? "",
                type: item.eventType,
                deliveries: item.deliveries,
              })),
              next,
            })),
            Effect.mapError(safeError),
          ),
      publish_event: ({ id, type, recipient, data }) =>
        !allowPublish
          ? Effect.fail(
              "Publishing disabled. Start dh mcp with --allow-publish to opt in.",
            )
          : api.requests
              .publish({ params, payload: { id, type, recipient, data } })
              .pipe(
                Effect.tap(() => changed),
                Effect.mapError(safeError),
              ),
      get_timeline: ({ requestId }) =>
        api.timeline
          .request({ params: { environmentId, requestId } })
          .pipe(
            Effect.map(TimelineSummary.describe),
            Effect.mapError(safeError),
          ),
      list_deliveries: () =>
        api.deliveries.list({ params, query: { limit: 20 } }).pipe(
          Effect.map((page) => ({
            items: page.items.map(DeliveryResult.describe),
          })),
          Effect.mapError(safeError),
        ),
      replay_delivery: ({ deliveryId }) =>
        !allowReplay
          ? Effect.fail(
              "Managed replay disabled. Start dh mcp with --allow-replay to opt in.",
            )
          : api.deliveries
              .replay({ params: { environmentId, deliveryId } })
              .pipe(
                Effect.tap(() => changed),
                Effect.map((d) => ({
                  deliveryId: d.id,
                  accepted: true as const,
                })),
                Effect.mapError(safeError),
              ),
      test_custom: ({ source, body }) =>
        !allowCustomTest
          ? Effect.fail(
              "Custom tests disabled. Start dh mcp with --allow-custom-test to opt in.",
            )
          : api.sources
              .test({ params: { environmentId, source }, payload: { body } })
              .pipe(
                Effect.tap(() => changed),
                Effect.map((r) => ({
                  id: r.id,
                  held: r.held,
                  deliveries: r.deliveries,
                })),
                Effect.mapError(safeError),
              ),
      list_providers: () =>
        api.routing.providers({ params }).pipe(
          Effect.map((providers) => ({ environmentId, providers })),
          Effect.mapError(safeError),
        ),
      list_connections: () =>
        sources.pipe(
          Effect.map((list) => ({
            environmentId,
            sources: list.sources.map((s) => ({
              source: s.name,
              destinations: s.destinations,
              provider: s.verify?.preset?.name,
              mode: s.verify?.mode,
              secretSet: s.secret !== null,
              held: s.heldNow.count,
              tests: Fixtures.forProvider(s.verify?.preset?.name ?? "").map(
                (f) => f.event,
              ),
            })),
          })),
          Effect.mapError(safeError),
        ),
      authorize_provider: (payload) =>
        api.routing
          .authorize({ params, payload })
          .pipe(Effect.mapError(safeError)),
      connect_provider: ({ register, ...input }) =>
        setupInput(input, register === true, apiUrl).pipe(
          Effect.flatMap((payload) => api.routing.setup({ params, payload })),
          Effect.tap(() => changed),
          Effect.map((r) => ({
            ...r,
            ...(r.registered && input.via !== "listen"
              ? {}
              : {
                  next: [
                    !r.registered && secretHint(r.source),
                    input.via === "listen" && onMachine,
                  ]
                    .filter(Boolean)
                    .join(" "),
                }),
          })),
          Effect.mapError(safeError),
        ),
      connect_custom: ({ verify, ...target }) =>
        api.routing.connect({ params, payload: { target, verify } }).pipe(
          Effect.mapError(connectError),
          Effect.tap(() => changed),
          Effect.map((r) => ({
            environmentId,
            version: r.version,
            verify,
            next: [
              verify === "none"
                ? noCheck
                : NextCommand.held(verify) + " " + secretHint(target.source),
              target.via === "listen" && onMachine,
            ]
              .filter(Boolean)
              .join(" "),
          })),
          Effect.mapError(safeError),
        ),
      test_connection: ({ source, event }) =>
        Effect.gen(function* () {
          const overview = (yield* sources.pipe(
            Effect.mapError(safeError),
          )).sources.find((s) => s.name === source);
          const fixture = Fixtures.find(
            overview?.verify?.preset?.name ?? "",
            event,
          );
          if (Option.isNone(fixture) || !overview?.secret)
            return yield* Effect.fail(
              "Choose a listed test event on a source with a secret.",
            );
          const { body, headers } = yield* Fixtures.build(fixture.value).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          );
          const r = yield* api.sources
            .test({
              params: { environmentId, source },
              payload: { body, headers, fault: undefined },
            })
            .pipe(Effect.mapError(safeError));
          yield* changed;
          return {
            id: r.id,
            held: r.held,
            verification: r.verification?.status,
            deliveries: r.deliveries,
          };
        }),
      get_delivery: ({ deliveryId }) =>
        api.deliveries.get({ params: { environmentId, deliveryId } }).pipe(
          Effect.map(({ delivery }) => DeliveryResult.describe(delivery)),
          Effect.mapError(safeError),
        ),
    });
    yield* Layer.launch(
      McpServer.layerStdio({
        name: "durablehooks",
        version,
        protocols: [
          McpProtocol.v2025_11_25,
          McpProtocol.v2025_06_18,
          McpProtocol.v2025_03_26,
          McpProtocol.v2024_11_05,
        ],
        onStdinEnd: "drain",
        registrations: McpServer.toolkit(tools).pipe(Layer.provide(handlers)),
      }),
    ).pipe(Effect.provideService(Logger.LogToStderr, true), Effect.orDie);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Manage receiving, subscribers, publishing and delivery recovery over MCP on stdio",
  ),
);
