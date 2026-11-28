#!/usr/bin/env bun
/**
 * `dh`, the Durablehooks command line.
 *
 * It is a client of the management API and nothing more: every command calls
 * the same contract the API Worker serves, through a client derived from it.
 * `--json` prints a command's result exactly as the API encodes it, for
 * scripts and agents.
 *
 * Before `dh login` it talks to the local stack, which runs with sign-in off.
 * `dh login` signs in to a hosted API through the browser and makes it
 * current: plain commands then act on the environment login selected, until
 * `dh use local` or `dh logout`. `--local` goes to the local stack for one
 * command. `Target.ts` has the whole order in which flags, environment
 * variables and what is remembered decide.
 *
 * A command that changes something says, on stderr, which environment and
 * API it acted on, so stdout stays exactly the result.
 *
 * `dh send` and `dh tail` are the loop of trying it out: send a webhook to
 * the environment, and watch it arrive and be delivered. `dh send` posts to
 * ingest, not the API, at the address the API says ingest is served at
 * (`GET /v1/addresses`), so there is no address of ingest's to give.
 */
import { Api, defaultPageSize, defaultWindow } from "@durablehooks/api/Api";
import * as ListenerId from "@durablehooks/api/ListenerId";
import { Outcome, Presence } from "@durablehooks/api/Relay";
import { Activity } from "@durablehooks/delivery/application/Activity";
import {
  DeliveryDetail,
  DeliveryPage,
  ReplayedBatch,
} from "@durablehooks/delivery/application/Deliveries";
import {
  DeliveriesFilter,
  maxPageSize,
  RequestPage,
} from "@durablehooks/delivery/application/Requests";
import {
  Delivery,
  DeliveryStatus,
} from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Window } from "@durablehooks/delivery/domain/Stats";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { AppliedRouting } from "@durablehooks/routing/application/Routing";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { IssuedApiKey } from "@durablehooks/tenancy/application/ApiKeys";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Cause,
  Config,
  Console,
  DateTime,
  Duration,
  Effect,
  Exit,
  FileSystem,
  flow,
  Option,
  Predicate,
  Redacted,
  Runtime,
  Schema,
} from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import { SecureRandom } from "effect/crypto";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as ActivityFormat from "./ActivityFormat.ts";
import * as Ago from "./Ago.ts";
import * as Browser from "./Browser.ts";
import * as ConfigFile from "./ConfigFile.ts";
import * as Credentials from "./Credentials.ts";
import * as DeliveryFormat from "./DeliveryFormat.ts";
import * as DeviceSignIn from "./DeviceSignIn.ts";
import * as Listen from "./Listen.ts";
import * as ListenerFormat from "./ListenerFormat.ts";
import * as ListenRules from "./ListenRules.ts";
import * as MachineName from "./MachineName.ts";
import * as Replay from "./Replay.ts";
import * as RequestFormat from "./RequestFormat.ts";
import * as Send from "./Send.ts";
import * as Tail from "./Tail.ts";
import * as Target from "./Target.ts";
import * as TenancyFormat from "./TenancyFormat.ts";
import * as Unavailable from "./Unavailable.ts";

/**
 * Where `alchemy dev` serves the API Worker. The CLI reads the variable the
 * stack does, so a stack moved to another port is still the local one.
 * Where the local ingest is, the local API says, as a hosted one does.
 */
const localStack = Effect.gen(function* () {
  const api = yield* Config.Number("DURABLEHOOKS_DEV_API_PORT").pipe(
    Config.withDefault(4401),
  );
  return { apiUrl: `http://localhost:${api}` };
}).pipe(Effect.orDie);

const dh = Command.make("dh").pipe(
  Command.withSharedFlags({
    apiUrl: Flag.String("api-url").pipe(
      Flag.withDescription(
        "Base URL of the Durablehooks API (or DURABLEHOOKS_API_URL). Defaults to the one `dh login` signed in to, else the local stack",
      ),
      Flag.withFallbackConfig(Config.String("DURABLEHOOKS_API_URL")),
      Flag.optional,
    ),
    local: Flag.Boolean("local").pipe(
      Flag.withDescription(
        "Talk to the local stack for this command, whatever `dh login` selected",
      ),
      Flag.withDefault(false),
    ),
    environment: Flag.String("environment").pipe(
      Flag.withAlias("e"),
      Flag.withDescription(
        "The environment to act on (or DURABLEHOOKS_ENVIRONMENT). Defaults to an API key's own, else the one `dh use` selected, else the local one",
      ),
      Flag.withFallbackConfig(Config.String("DURABLEHOOKS_ENVIRONMENT")),
      Flag.withSchema(EnvironmentId),
      Flag.optional,
    ),
    apiKey: Flag.Redacted("api-key").pipe(
      Flag.withDescription(
        "An API key to send (or DURABLEHOOKS_API_KEY). Without one, the session from `dh login` is used",
      ),
      Flag.withFallbackConfig(Config.Redacted("DURABLEHOOKS_API_KEY")),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the result as JSON"),
      Flag.withDefault(false),
    ),
  }),
  Command.withDescription("Durablehooks: webhooks on Durable Objects"),
);

/** The API, credential and environment this command goes to. */
const target = Effect.gen(function* () {
  const root = yield* dh;
  const local = yield* localStack;
  return yield* Effect.fromResult(
    Target.resolve(root, yield* Credentials.load, local.apiUrl),
  );
});

/**
 * The API that `dh login`, `dh logout` and `dh use` mean, which may be
 * remembered rather than current: see `Target.remembered`.
 */
const rememberedApi = Effect.gen(function* () {
  const root = yield* dh;
  const local = yield* localStack;
  return yield* Effect.fromResult(
    Target.remembered(root, yield* Credentials.load, local.apiUrl),
  );
});

const clientFor = (apiUrl: string, token: Option.Option<Redacted.Redacted>) =>
  HttpApiClient.make(Api, {
    baseUrl: apiUrl,
    transformClient: (client) =>
      Unavailable.client(
        Option.isSome(token)
          ? HttpClient.mapRequest(
              client,
              HttpClientRequest.bearerToken(Redacted.value(token.value)),
            )
          : client,
      ),
  });
type ApiClient = Effect.Success<ReturnType<typeof clientFor>>;

const tokenOf = (
  credential: Target.Credential,
): Option.Option<Redacted.Redacted> => {
  switch (credential._tag) {
    case "None":
      return Option.none();
    case "ApiKey":
      return Option.some(credential.key);
    case "Session":
      return Option.some(Redacted.make(credential.token));
  }
};

const client = Effect.gen(function* () {
  const { api, credential } = yield* target;
  return yield* clientFor(api.url, tokenOf(credential));
});

/** No environment was named, and none is selected for a hosted API. */
class EnvironmentUnselected extends Schema.TaggedError<EnvironmentUnselected>()(
  "EnvironmentUnselected",
  { message: Schema.String },
) {}

const unselected = (where: Target.Target) =>
  new EnvironmentUnselected({
    message:
      where.credential._tag === "Session"
        ? `No environment is selected for ${where.api.url}.\nChoose one with \`dh use\`, or name one with -e.`
        : `You are not signed in to ${where.api.url}.\nSign in with \`dh login\`, or give a key with --api-key.`,
  });

/** The environment a target's choice comes to. */
const environmentOf = Effect.fnUntraced(function* (where: Target.Target) {
  const choice = where.environment;
  switch (choice._tag) {
    case "Named":
    case "Selected":
      return choice.id;
    case "Local":
      return localEnvironment;
    case "OfKey": {
      const api = yield* clientFor(where.api.url, tokenOf(where.credential));
      const who = yield* api.session.whoami();
      if (who._tag === "KeyHolder") {
        return who.environmentId;
      }
      // A key on a stack with sign-in off stands for nobody in particular.
      if (where.api.local) {
        return localEnvironment;
      }
      return yield* unselected(where);
    }
    case "Unselected":
      return yield* unselected(where);
  }
});

/** The environment this command acts on. */
const environment = Effect.flatMap(target, environmentOf);

/** An environment by name if the API will say it, else by identifier. */
const describe = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
  const api = yield* client;
  const found = yield* api.environments
    .get({ params: { environmentId } })
    .pipe(Effect.option);
  return Option.match(found, {
    onSome: TenancyFormat.environmentLabel,
    onNone: () =>
      environmentId === localEnvironment ? "local" : String(environmentId),
  });
});

/**
 * Says, on stderr, where a change was made. Stdout keeps only the result,
 * so `--json` output is unchanged.
 */
const actedOn = Effect.fnUntraced(function* (place: string) {
  const { api } = yield* target;
  yield* Console.error(`${place}, at ${api.url}.`);
});

const actedOnEnvironment = Effect.fnUntraced(function* (
  environmentId: EnvironmentId,
) {
  yield* actedOn(`In ${yield* describe(environmentId)}`);
});

/** A stored session the API no longer accepts. */
class SessionEnded extends Schema.TaggedError<SessionEnded>()("SessionEnded", {
  message: Schema.String,
}) {}

/**
 * Turns the API's 401 into "your session has ended" when the credential
 * sent was a session `dh login` stored: it expired, or was ended elsewhere.
 */
const sessionEnded = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.catchIf(
      (error) => Predicate.isTagged(error, "Unauthorized"),
      (error) =>
        Effect.flatMap(
          target,
          (where): Effect.Effect<never, SessionEnded | typeof error> =>
            where.credential._tag === "Session"
              ? Effect.fail(
                  new SessionEnded({
                    message: `Your session for ${where.api.url} has ended. Run \`dh login\` to sign in again.`,
                  }),
                )
              : Effect.fail(error),
        ),
    ),
  );

const printJson = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.flatMap((json) => Console.log(JSON.stringify(json, null, 2))),
  );

/** How far back a list goes, as `--since 24h`. */
const since = Flag.String("since").pipe(
  Flag.withDescription(
    "Show only what arrived in the last so long, such as 90m, 24h or 7d",
  ),
  Flag.withSchema(Ago.Ago),
  Flag.optional,
);

/** The moment `--since` names, counted back from now. */
const sinceTime = Effect.fnUntraced(function* (ago: Option.Option<string>) {
  if (Option.isNone(ago)) {
    return undefined;
  }
  return DateTime.subtractDuration(
    yield* DateTime.now,
    Ago.toDuration(ago.value),
  );
});

const list = Command.make(
  "list",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withDescription(`How many to show, up to ${maxPageSize}`),
      Flag.withDefault(defaultPageSize),
    ),
    before: Flag.String("before").pipe(
      Flag.withDescription("Show only requests older than this one"),
      Flag.withSchema(RequestId),
      Flag.optional,
    ),
    source: Flag.String("source").pipe(
      Flag.withDescription("Show only requests from this source"),
      Flag.optional,
    ),
    deliveries: Flag.Literals("deliveries", DeliveriesFilter.literals).pipe(
      Flag.withDescription(
        "Show only requests with a delivery that failed, or one still pending, or with none",
      ),
      Flag.optional,
    ),
    since,
  },
  Effect.fn(function* ({ limit, before, source, deliveries, since }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.requests.list({
      params: { environmentId: environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        source: Option.getOrUndefined(source),
        deliveries: Option.getOrUndefined(deliveries),
        since: yield* sinceTime(since),
      },
    });

    if (root.json) {
      return yield* printJson(RequestPage, page);
    }
    if (page.items.length === 0) {
      return yield* Console.log("No requests yet.");
    }
    for (const summary of page.items) {
      yield* Console.log(RequestFormat.summaryLine(summary));
    }
    if (page.next !== null) {
      yield* Console.log(`\nMore: --before ${page.next}`);
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("List received requests, newest first"),
  Command.withAlias("ls"),
);

const get = Command.make(
  "get",
  {
    id: Argument.String("request-id").pipe(
      Argument.withDescription("The request to show, such as req_01..."),
      Argument.withSchema(RequestId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const request = yield* api.requests.get({
      params: { environmentId: environmentId, requestId: id },
    });

    if (root.json) {
      return yield* printJson(ReceivedRequest, request);
    }
    yield* Console.log(RequestFormat.detail(request));
  }, sessionEnded),
).pipe(Command.withDescription("Show one request with its headers and body"));

const requestDeliveries = Command.make(
  "deliveries",
  {
    id: Argument.String("request-id").pipe(
      Argument.withDescription("The request, such as req_01..."),
      Argument.withSchema(RequestId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const owed = yield* api.requests.deliveries({
      params: { environmentId: environmentId, requestId: id },
    });

    if (root.json) {
      return yield* printJson(Schema.Array(DeliveryDetail), owed);
    }
    if (owed.length === 0) {
      return yield* Console.log(
        "No deliveries: no connection sent this request anywhere.",
      );
    }
    yield* Console.log(owed.map(DeliveryFormat.detail).join("\n\n"));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Show every delivery a request was given, with their attempts",
  ),
);

const replayRequest = Command.make(
  "replay",
  {
    id: Argument.String("request-id").pipe(
      Argument.withDescription("The request to replay, such as req_01..."),
      Argument.withSchema(RequestId),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription(
        "Replay it only to this destination, of those routing sends its source to",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ id, destination }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const replayed = yield* api.requests.replay({
      params: { environmentId, requestId: id },
      payload: { destination: Option.getOrUndefined(destination) },
    });
    yield* actedOnEnvironment(environmentId);

    if (root.json) {
      return yield* printJson(Schema.Array(Delivery), replayed);
    }
    yield* Console.log(Replay.requestReplayed(replayed, destination));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Replay a request to where routing sends its source now: each delivery is attempted again, and one is created for a destination it has none for",
  ),
);

const requests = Command.make("requests").pipe(
  Command.withDescription("Webhooks as they were received"),
  Command.withSubcommands([list, get, requestDeliveries, replayRequest]),
);

const listDeliveries = Command.make(
  "list",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withDescription(`How many to show, up to ${maxPageSize}`),
      Flag.withDefault(defaultPageSize),
    ),
    before: Flag.String("before").pipe(
      Flag.withDescription("Show only deliveries older than this one"),
      Flag.withSchema(DeliveryId),
      Flag.optional,
    ),
    status: Flag.Literals("status", DeliveryStatus.literals).pipe(
      Flag.withDescription("Show only deliveries in this state"),
      Flag.optional,
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("Show only deliveries to this destination"),
      Flag.optional,
    ),
    since,
  },
  Effect.fn(function* ({ limit, before, status, destination, since }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.deliveries.list({
      params: { environmentId: environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        status: Option.getOrUndefined(status),
        destination: Option.getOrUndefined(destination),
        since: yield* sinceTime(since),
      },
    });

    if (root.json) {
      return yield* printJson(DeliveryPage, page);
    }
    if (page.items.length === 0) {
      return yield* Console.log("No deliveries yet.");
    }
    for (const delivery of page.items) {
      yield* Console.log(DeliveryFormat.summaryLine(delivery));
    }
    if (page.next !== null) {
      yield* Console.log(`\nMore: --before ${page.next}`);
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("List deliveries, newest first"),
  Command.withAlias("ls"),
);

const getDelivery = Command.make(
  "get",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription("The delivery to show, such as dlv_01..."),
      Argument.withSchema(DeliveryId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const detail = yield* api.deliveries.get({
      params: { environmentId: environmentId, deliveryId: id },
    });

    if (root.json) {
      return yield* printJson(DeliveryDetail, detail);
    }
    yield* Console.log(DeliveryFormat.detail(detail));
  }, sessionEnded),
).pipe(Command.withDescription("Show one delivery with its attempts"));

const replayDeliveries = Command.make(
  "replay",
  {
    id: Argument.String("delivery-id").pipe(
      Argument.withDescription(
        "The delivery to replay, such as dlv_01..., whatever its status",
      ),
      Argument.withSchema(DeliveryId),
      Argument.optional,
    ),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription("Replay every failed delivery, instead of one"),
      Flag.withDefault(false),
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("With --failed: only those to this destination"),
      Flag.optional,
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription(
        "With --failed: only those created in the last so long, such as 90m, 24h or 7d",
      ),
      Flag.withSchema(Ago.Ago),
      Flag.optional,
    ),
  },
  Effect.fn(function* (input) {
    const chosen = yield* Effect.fromResult(Replay.choose(input));
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;

    if (chosen._tag === "One") {
      const delivery = yield* api.deliveries.replay({
        params: { environmentId, deliveryId: chosen.id },
      });
      yield* actedOnEnvironment(environmentId);
      if (root.json) {
        return yield* printJson(Delivery, delivery);
      }
      return yield* Console.log(DeliveryFormat.summaryLine(delivery));
    }

    // A batch at a time, until the API says none is left. Each batch
    // starts below the last one's oldest, so it ends.
    const from = yield* sinceTime(chosen.since);
    const replayed: Array<DeliveryId> = [];
    let before: DeliveryId | undefined;
    do {
      const batch = yield* api.deliveries.replayMatching({
        params: { environmentId },
        payload: {
          status: "failed",
          destination: Option.getOrUndefined(chosen.destination),
          since: from,
          before,
        },
      });
      replayed.push(...batch.replayed);
      before = batch.next ?? undefined;
    } while (before !== undefined);
    yield* actedOnEnvironment(environmentId);

    if (root.json) {
      return yield* printJson(ReplayedBatch, { replayed, next: null });
    }
    yield* Console.log(Replay.replayedCount(replayed.length));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Replay a delivery, or every failed one with --failed: each is attempted again, as another attempt of its own",
  ),
);

const deliveries = Command.make("deliveries").pipe(
  Command.withDescription(
    "Requests on their way to a destination, and what came of each attempt",
  ),
  Command.withSubcommands([listDeliveries, getDelivery, replayDeliveries]),
);

/**
 * Where the API says ingest is served: the origin every address a sender
 * posts to begins with. Only the API knows; `dh` is never told it otherwise.
 */
const ingestOf = (api: ApiClient) =>
  api.addresses.get().pipe(Effect.map((addresses) => addresses.ingest));

/**
 * An environment's address in `/in/<address>/<source>`: its slug where there
 * is a directory to read it from. On a stack with sign-in off there is none,
 * and the address is `local` or the identifier itself.
 */
const addressOf = (api: ApiClient, environmentId: EnvironmentId) =>
  api.environments.get({ params: { environmentId } }).pipe(
    Effect.map((environment): string => environment.slug),
    Effect.catch(() =>
      Effect.succeed(
        environmentId === localEnvironment ? "local" : environmentId,
      ),
    ),
  );

/**
 * Where a sender posts to for an environment, before the source name, for a
 * command that shows it beside its own result. That result is already had,
 * so an API that cannot say where ingest is served leaves the path alone
 * rather than failing the command.
 */
const ingestBaseOn = Effect.fnUntraced(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
) {
  const origin = yield* ingestOf(api).pipe(
    Effect.catch(() => Effect.succeed("")),
  );
  return `${origin}/in/${yield* addressOf(api, environmentId)}`;
});

const ingestBase = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
  return yield* ingestBaseOn(yield* client, environmentId);
});

const apply = Command.make(
  "apply",
  {
    config: Flag.String("config").pipe(
      Flag.withAlias("c"),
      Flag.withDescription("The config file to apply"),
      Flag.withDefault(ConfigFile.defaultPath),
    ),
  },
  Effect.fn(function* ({ config }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const definition = yield* ConfigFile.load(config);
    const api = yield* client;
    const applied = yield* api.routing.apply({
      params: { environmentId: environmentId },
      payload: definition,
    });
    yield* actedOnEnvironment(environmentId);

    if (root.json) {
      return yield* printJson(AppliedRouting, applied);
    }
    yield* Console.log(
      DeliveryFormat.routing(applied, yield* ingestBase(environmentId)),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Make a config file the environment's routing, replacing what was there",
  ),
);

const routing = Command.make(
  "routing",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const applied = yield* api.routing.get({
      params: { environmentId: environmentId },
    });

    if (root.json) {
      return yield* printJson(AppliedRouting, applied);
    }
    yield* Console.log(
      DeliveryFormat.routing(applied, yield* ingestBase(environmentId)),
    );
  }, sessionEnded),
).pipe(Command.withDescription("Show the environment's routing"));

/** Nothing answered where the API says ingest is served. */
class IngestUnreachable extends Schema.TaggedError<IngestUnreachable>()(
  "IngestUnreachable",
  { message: Schema.String },
) {}

/** Ingest answered, and did not store the request. */
class IngestRefused extends Schema.TaggedError<IngestRefused>()(
  "IngestRefused",
  { message: Schema.String },
) {}

const decodeAccepted = Schema.decodeUnknownEffect(Send.Accepted);
const decodeRefused = Schema.decodeUnknownOption(Send.Refused);

/** The bytes `-d` names, or the sample when there is no `-d`. */
const bodyOf = Effect.fnUntraced(function* (
  source: Send.BodySource,
  name: SourceName,
) {
  switch (source._tag) {
    case "Sample":
      return new TextEncoder().encode(Send.sample(name, yield* DateTime.now));
    case "Text":
      return new TextEncoder().encode(source.text);
    case "Stdin":
      return yield* Effect.promise(() => Bun.stdin.bytes());
    case "File": {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.readFile(source.path).pipe(
        Effect.mapError(
          () =>
            new Send.SendUsage({
              message: `-d @${source.path}: there is no file there that can be read.`,
            }),
        ),
      );
    }
  }
});

const send = Command.make(
  "send",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        "The source to send as, such as stripe: the last part of the ingest address",
      ),
      Argument.withSchema(SourceName),
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription(
        "The body: text, @file to read a file, or - to read standard input. A small JSON test event when absent",
      ),
      Flag.optional,
    ),
    header: Flag.String("header").pipe(
      Flag.withAlias("H"),
      Flag.withDescription(
        'A header to send, as "name: value". Repeat it for more. The body is sent as application/json unless one sets content-type',
      ),
      Flag.atLeast(0),
    ),
  },
  Effect.fn(function* ({ source, data, header }) {
    const root = yield* dh;
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const headers = yield* Effect.fromResult(Send.headers(header));
    const body = yield* bodyOf(
      Send.bodySource(Option.getOrUndefined(data)),
      source,
    );
    const api = yield* client;
    const origin = yield* ingestOf(api);
    const url = `${origin}/in/${yield* addressOf(api, environmentId)}/${source}`;

    const { "content-type": _, ...rest } = headers;
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(rest),
      HttpClientRequest.bodyUint8Array(body, Send.contentTypeOf(headers)),
    );
    const http = yield* HttpClient.HttpClient;
    // Ingest answers 503 only when it did not store the request, so sending
    // it again cannot store it twice.
    const response = yield* Unavailable.whileUnavailable(
      http.execute(request),
    ).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        error.reason._tag === "TransportError"
          ? Effect.fail<HttpClientError.HttpClientError | IngestUnreachable>(
              new IngestUnreachable({
                message: `Nothing answered at ${origin}, where ${where.api.url} says ingest is served.${
                  where.api.local
                    ? "\nStart the local stack with `bun run dev`."
                    : ""
                }`,
              }),
            )
          : Effect.fail<HttpClientError.HttpClientError | IngestUnreachable>(
              error,
            ),
      ),
    );
    yield* Console.error(`Sent to ${url}.`);
    const answer = yield* response.json.pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (response.status !== 200) {
      const said = Option.match(decodeRefused(answer), {
        onNone: () => "",
        onSome: (refused) => `: ${refused.error}`,
      });
      return yield* new IngestRefused({
        message: `Ingest answered ${response.status}${said}. The request was not stored.`,
      });
    }
    const accepted = yield* decodeAccepted(answer).pipe(Effect.orDie);

    if (root.json) {
      return yield* printJson(Send.Accepted, accepted);
    }
    yield* Console.log(Send.accepted(accepted, source));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Send a webhook to the environment, as a provider would, and say what became of it",
  ),
);

/** Every item newer than `mark`, across as many pages as that takes. */
const newerThan = <A extends { readonly id: string }, Id extends string, E, R>(
  page: (
    before: Id | undefined,
  ) => Effect.Effect<
    { readonly items: ReadonlyArray<A>; readonly next: Id | null },
    E,
    R
  >,
  mark: string | null,
): Effect.Effect<ReadonlyArray<A>, E, R> =>
  Effect.gen(function* () {
    const found: Array<A> = [];
    let before: Id | undefined;
    while (true) {
      const { items, next } = yield* page(before);
      const { fresh, reachedMark } = Tail.newer(items, mark);
      found.push(...fresh);
      if (reachedMark || next === null) {
        return found;
      }
      before = next;
    }
  });

const printEvent = Effect.fnUntraced(function* (
  event: Tail.TailEvent,
  json: boolean,
) {
  if (json) {
    // One event per line, so a script can read them as they come.
    const encoded = yield* Schema.encodeEffect(
      Schema.toCodecJson(Tail.TailEvent),
    )(event).pipe(Effect.orDie);
    return yield* Console.log(JSON.stringify(encoded));
  }
  switch (event._tag) {
    case "Received":
      return yield* Console.log(RequestFormat.arrivalLine(event.request));
    case "Retrying":
      return yield* Console.log(
        DeliveryFormat.retryLine(event.delivery, yield* DateTime.now),
      );
    case "Settled":
      return yield* Console.log(DeliveryFormat.outcomeLine(event.delivery));
  }
});

const tail = Command.make(
  "tail",
  {
    interval: Flag.Int("interval").pipe(
      Flag.withDescription(
        "How often to look for what is new, in milliseconds (at least 100)",
      ),
      Flag.withDefault(1000),
    ),
  },
  Effect.fn(function* ({ interval }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const params = { environmentId };
    const pause = Duration.millis(Math.max(interval, 100));

    const requestsSince = (mark: string | null) =>
      newerThan(
        (before: RequestId | undefined) =>
          api.requests.list({ params, query: { limit: maxPageSize, before } }),
        mark,
      );
    const deliveriesSince = (mark: string | null) =>
      newerThan(
        (before: DeliveryId | undefined) =>
          api.deliveries.list({
            params,
            query: { limit: maxPageSize, before },
          }),
        mark,
      );

    const [firstRequests, firstDeliveries] = yield* Effect.all([
      api.requests.list({ params, query: { limit: 1 } }),
      api.deliveries.list({ params, query: { limit: 1 } }),
    ]);
    let seen = Tail.start(firstRequests.items, firstDeliveries.items);
    const { api: where } = yield* target;
    yield* Console.error(
      `Watching ${yield* describe(environmentId)}, at ${where.url}: each request as it arrives (-->), each delivery as it settles and each attempt that will be retried (<--). Press Ctrl-C to stop.`,
    );

    while (true) {
      yield* Effect.sleep(pause);
      // Deliveries before requests: a delivery is stored in the same
      // transaction as its request, so every delivery found here has its
      // request in the look that follows, and is never shown before it.
      const [deliveries, followed] = yield* Effect.all(
        [
          deliveriesSince(seen.lastDelivery),
          Effect.forEach(
            seen.pending.map((watched) => watched.id),
            (deliveryId) =>
              api.deliveries.get({ params: { ...params, deliveryId } }).pipe(
                Effect.map((detail): Option.Option<Delivery> =>
                  Option.some(detail.delivery),
                ),
                Effect.catchTag("DeliveryNotFound", () =>
                  Effect.succeed(Option.none<Delivery>()),
                ),
              ),
            { concurrency: 8 },
          ),
        ],
        { concurrency: "unbounded" },
      );
      const requests = yield* requestsSince(seen.lastRequest);
      const observed = Tail.observe(seen, requests, [
        ...deliveries,
        ...followed.flatMap(Option.toArray),
      ]);
      seen = observed.seen;
      for (const event of observed.events) {
        yield* printEvent(event, root.json);
      }
    }
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Watch the environment: each request as it arrives, each attempt that failed and will be retried, and each delivery as it settles, until Ctrl-C",
  ),
);

/** An environment with the workspace it belongs to. */
interface Placed {
  readonly workspace: Workspace;
  readonly environment: Environment;
}

/** Every environment the caller can see, across their workspaces. */
const everyEnvironment = Effect.fnUntraced(function* (
  api: ApiClient,
  workspaces: ReadonlyArray<Workspace>,
) {
  const lists = yield* Effect.forEach(workspaces, (workspace) =>
    api.environments
      .list({ params: { workspaceId: workspace.id } })
      .pipe(
        Effect.map((all) =>
          all.map((environment): Placed => ({ workspace, environment })),
        ),
      ),
  );
  return lists.flat();
});

const placedLine = ({ workspace, environment }: Placed): string =>
  `${workspace.name} / ${TenancyFormat.environmentLine(environment)}`;

/** Whether a person is at the keyboard to choose from a list. */
const interactive = Effect.sync(
  () => process.stdin.isTTY === true && process.stdout.isTTY === true,
);

/** Asks which environment, when someone is there to answer. */
const ask = Effect.fnUntraced(function* (all: ReadonlyArray<Placed>) {
  if (!(yield* interactive)) {
    return Option.none<Placed>();
  }
  return yield* Prompt.Select({
    message: "Which environment should commands act on?",
    choices: all.map((placed) => ({
      title: `${placed.workspace.name} / ${placed.environment.name}`,
      description: `/in/${placed.environment.slug}`,
      value: placed,
    })),
  }).pipe(
    Effect.map(Option.some),
    Effect.catch(() => Effect.succeed(Option.none<Placed>())),
  );
});

const personal = DisplayName.make("Personal");
const production = DisplayName.make("production");

/**
 * The environment plain commands should act on after signing in, creating
 * the defaults when the account has nowhere to work yet. `note` says what
 * was done, or why nothing was selected.
 */
const chooseAfterLogin = Effect.fnUntraced(function* (
  api: ApiClient,
  previous: EnvironmentId | undefined,
) {
  const workspaces = yield* api.workspaces.list();
  const [only, ...others] = workspaces;
  if (only === undefined) {
    const workspace = yield* api.workspaces.create({
      payload: { name: personal },
    });
    const created = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: production },
    });
    return {
      picked: Option.some<Placed>({ workspace, environment: created }),
      note: `Created the workspace ${workspace.name} and its environment ${created.name}.`,
    };
  }

  const all = yield* everyEnvironment(api, workspaces);
  if (all.length === 0 && others.length === 0) {
    const created = yield* api.environments.create({
      params: { workspaceId: only.id },
      payload: { name: production },
    });
    return {
      picked: Option.some<Placed>({ workspace: only, environment: created }),
      note: `Created the environment ${created.name} in ${only.name}.`,
    };
  }
  if (all.length === 0) {
    return {
      picked: Option.none<Placed>(),
      note: "None of your workspaces has an environment. Create one with `dh environments create <name> -w <workspace>`.",
    };
  }

  const kept = all.find((placed) => placed.environment.id === previous);
  if (kept !== undefined) {
    return { picked: Option.some(kept), note: "" };
  }
  const [single, ...more] = all;
  if (single !== undefined && more.length === 0) {
    return { picked: Option.some(single), note: "" };
  }
  const chosen = yield* ask(all);
  return {
    picked: chosen,
    note: Option.isSome(chosen)
      ? ""
      : "You have several environments, and none is selected. Choose one with `dh use`.",
  };
});

const LoginResult = Schema.Struct({
  apiUrl: Schema.String,
  email: Schema.String,
  environment: Schema.NullOr(Environment),
});

const SelectResult = Schema.Struct({
  apiUrl: Schema.String,
  environmentId: Schema.NullOr(EnvironmentId),
  environment: Schema.NullOr(Environment),
});

/** `dh login` and `dh use` were not told which API, and nothing says. */
const noApi = new Target.TargetUnclear({
  message:
    "Which API? Give its address once, as --api-url https://..., and it is remembered after that.",
});

const login = Command.make(
  "login",
  {
    noBrowser: Flag.Boolean("no-browser").pipe(
      Flag.withDescription(
        "Only print the address to approve the sign-in at; do not open a browser",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ noBrowser }) {
    const root = yield* dh;
    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      return yield* noApi;
    }
    const where = known.value;

    const anonymous = yield* clientFor(where.url, Option.none());
    const who = yield* anonymous.session.whoami().pipe(
      Effect.map(Option.some),
      Effect.catchTag("Unauthorized", () => Effect.succeed(Option.none())),
    );
    if (Option.isSome(who) && who.value._tag === "Anyone") {
      return yield* Console.log(
        `Sign-in is off on ${where.url}: there is nothing to sign in to. Commands work without it.`,
      );
    }

    const code = yield* DeviceSignIn.requestCode(where.url);
    yield* Console.error(
      [
        "To sign in, open this address and approve the code:",
        "",
        `  ${code.verification_uri_complete}`,
        "",
        `  Code: ${DeviceSignIn.formatCode(code.user_code)}`,
        "",
      ].join("\n"),
    );
    if (!noBrowser && !(yield* Browser.open(code.verification_uri_complete))) {
      yield* Console.error(
        "The browser could not be opened. Open the address yourself.",
      );
    }
    yield* Console.error("Waiting for approval. Press Ctrl-C to stop.");

    const token = yield* DeviceSignIn.awaitApproval(where.url, code);
    const email = yield* DeviceSignIn.accountOf(where.url, token);
    const previous = (yield* Credentials.load).sessions[where.url]?.environment;
    const signedIn = yield* clientFor(where.url, Option.some(token));
    const { picked, note } = yield* chooseAfterLogin(signedIn, previous);

    yield* Credentials.modify(
      flow(
        Credentials.withSession(where.url, {
          token: Redacted.value(token),
          email,
          ...Option.match(picked, {
            onNone: () => ({}),
            onSome: (placed) => ({ environment: placed.environment.id }),
          }),
        }),
        Credentials.withCurrent(where.url),
      ),
    );

    if (root.json) {
      return yield* printJson(LoginResult, {
        apiUrl: where.url,
        email,
        environment: Option.match(picked, {
          onNone: () => null,
          onSome: (placed) => placed.environment,
        }),
      });
    }
    const lines = [`Signed in to ${where.url} as ${email}.`];
    if (note !== "") {
      lines.push(note);
    }
    if (Option.isSome(picked)) {
      lines.push(
        "",
        TenancyFormat.inUse({
          ...picked.value,
          ingest: yield* ingestBaseOn(signedIn, picked.value.environment.id),
        }),
        "",
        `Commands now act on ${picked.value.environment.name}. \`dh use\` changes that; --local or \`dh use local\` goes to the local stack.`,
      );
    }
    yield* Console.log(lines.join("\n"));
  }),
).pipe(
  Command.withDescription(
    "Sign in through the browser, and make this API the one commands go to",
  ),
);

/** Finds the environments a word names: an identifier, a slug, or a name. */
const named = (all: ReadonlyArray<Placed>, word: string) => {
  const byId = all.filter((placed) => placed.environment.id === word);
  if (byId.length > 0) {
    return byId;
  }
  const bySlug = all.filter((placed) => placed.environment.slug === word);
  if (bySlug.length > 0) {
    return bySlug;
  }
  return all.filter(
    (placed) => placed.environment.name.toLowerCase() === word.toLowerCase(),
  );
};

/** What `dh use` was asked for cannot be selected. */
class SelectionUnclear extends Schema.TaggedError<SelectionUnclear>()(
  "SelectionUnclear",
  { message: Schema.String },
) {}

const use = Command.make(
  "use",
  {
    choice: Argument.String("environment").pipe(
      Argument.withDescription(
        "An environment's identifier, slug or name, or `local` for the local stack. Asked for when absent",
      ),
      Argument.optional,
    ),
  },
  Effect.fn(function* ({ choice }) {
    const root = yield* dh;
    const local = yield* localStack;

    if (Option.isSome(choice) && choice.value === "local") {
      const stored = yield* Credentials.modify(
        Credentials.withCurrent(undefined),
      );
      if (root.json) {
        return yield* printJson(SelectResult, {
          apiUrl: local.apiUrl,
          environmentId: localEnvironment,
          environment: null,
        });
      }
      const kept = Object.keys(stored.sessions).filter(
        (url) => url !== local.apiUrl,
      );
      return yield* Console.log(
        [
          `Commands now go to the local stack, at ${local.apiUrl}.`,
          ...(kept.length > 0
            ? [
                `Your session for ${kept.join(", ")} is kept: \`dh use <environment>\` goes back to it.`,
              ]
            : []),
        ].join("\n"),
      );
    }

    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      return yield* noApi;
    }
    const where = known.value;
    const session = (yield* Credentials.load).sessions[where.url];
    if (session === undefined) {
      return yield* new SelectionUnclear({
        message: where.local
          ? `There is no session for ${where.url}. The local stack acts on its local environment without one.`
          : `There is no session for ${where.url}. Sign in with \`dh login\` first.`,
      });
    }

    const api = yield* clientFor(
      where.url,
      Option.some(Redacted.make(session.token)),
    );
    const all = yield* everyEnvironment(api, yield* api.workspaces.list());
    if (all.length === 0) {
      return yield* new SelectionUnclear({
        message:
          "You have no environments yet. Create one with `dh environments create <name>`.",
      });
    }

    let picked: Placed;
    if (Option.isSome(choice)) {
      const matches = named(all, choice.value);
      const [found, ...others] = matches;
      if (found === undefined) {
        return yield* new SelectionUnclear({
          message: [
            `No environment is called ${choice.value}. You have:`,
            ...all.map(placedLine),
          ].join("\n"),
        });
      }
      if (others.length > 0) {
        return yield* new SelectionUnclear({
          message: [
            `Several environments are called ${choice.value}. Name one by its identifier:`,
            ...matches.map(placedLine),
          ].join("\n"),
        });
      }
      picked = found;
    } else {
      const [single, ...more] = all;
      const asked =
        single !== undefined && more.length === 0
          ? Option.some(single)
          : yield* ask(all);
      if (Option.isNone(asked)) {
        return yield* new SelectionUnclear({
          message: [
            "Name the environment: dh use <environment>. You have:",
            ...all.map(placedLine),
          ].join("\n"),
        });
      }
      picked = asked.value;
    }

    yield* Credentials.modify(
      flow(
        Credentials.withEnvironment(where.url, picked.environment.id),
        Credentials.withCurrent(where.url),
      ),
    );
    if (root.json) {
      return yield* printJson(SelectResult, {
        apiUrl: where.url,
        environmentId: picked.environment.id,
        environment: picked.environment,
      });
    }
    yield* Console.log(
      [
        `Commands now act on ${picked.environment.name}, at ${where.url}.`,
        "",
        TenancyFormat.inUse({
          ...picked,
          ingest: yield* ingestBaseOn(api, picked.environment.id),
        }),
      ].join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Choose the environment plain commands act on, or `local` for the local stack",
  ),
);

const logout = Command.make(
  "logout",
  {},
  Effect.fn(function* () {
    const local = yield* localStack;
    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      return yield* Console.log("There is no session to sign out of.");
    }
    const where = known.value;
    const before = yield* Credentials.load;
    const session = before.sessions[where.url];
    if (session === undefined) {
      return yield* Console.log(`There was no session for ${where.url}.`);
    }

    const ended = yield* DeviceSignIn.signOut(
      where.url,
      Redacted.make(session.token),
    );
    yield* Credentials.modify(Credentials.withoutSession(where.url));

    const lines = [`Signed out of ${where.url}.`];
    if (!ended) {
      lines.push(
        "The API could not be told, so the session stays valid there until it expires. It is forgotten here.",
      );
    }
    if (before.current === where.url && !where.local) {
      lines.push(`Commands now go to the local stack, at ${local.apiUrl}.`);
    }
    yield* Console.log(lines.join("\n"));
  }),
).pipe(
  Command.withDescription(
    "End the session on the API and forget it here; commands go back to the local stack",
  ),
);

const whoami = Command.make(
  "whoami",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const where = yield* target;
    const api = yield* client;
    const who = yield* api.session.whoami();
    const environmentId = yield* environmentOf(where).pipe(
      Effect.map(Option.some),
      Effect.catchTag("EnvironmentUnselected", () =>
        Effect.succeed(Option.none()),
      ),
    );

    if (root.json) {
      // The principal as before, with where it was asked beside it.
      const principal = yield* Schema.encodeEffect(
        Schema.toCodecJson(Principal),
      )(who);
      return yield* Console.log(
        JSON.stringify(
          {
            ...(principal as object),
            apiUrl: where.api.url,
            environmentId: Option.getOrNull(environmentId),
          },
          null,
          2,
        ),
      );
    }
    yield* Console.log(
      [
        who._tag === "SignedInUser" && where.credential._tag === "Session"
          ? `Signed in as ${where.credential.email} (user ${who.userId}).`
          : TenancyFormat.principal(who),
        "",
        `  API          ${where.api.url}${where.api.local ? " (the local stack)" : ""}`,
        `  environment  ${
          Option.isSome(environmentId)
            ? yield* describe(environmentId.value)
            : "none selected: choose one with `dh use`"
        }`,
      ].join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Say who the API takes you for, and which API and environment commands go to",
  ),
);

const name = Argument.String("name").pipe(
  Argument.withDescription("A name for people to read"),
  Argument.withSchema(DisplayName),
);

const listWorkspaces = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const api = yield* client;
    const all = yield* api.workspaces.list();

    if (root.json) {
      return yield* printJson(Schema.Array(Workspace), all);
    }
    if (all.length === 0) {
      return yield* Console.log(
        "You are in no workspace. Create one with `dh workspaces create <name>`.",
      );
    }
    for (const workspace of all) {
      yield* Console.log(TenancyFormat.workspaceLine(workspace));
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("List the workspaces you belong to"),
  Command.withAlias("ls"),
);

const createWorkspace = Command.make(
  "create",
  { name },
  Effect.fn(function* (input) {
    const root = yield* dh;
    const api = yield* client;
    const workspace = yield* api.workspaces.create({ payload: input });
    yield* actedOn("Created");

    if (root.json) {
      return yield* printJson(Workspace, workspace);
    }
    yield* Console.log(`Created ${TenancyFormat.workspaceLine(workspace)}`);
  }, sessionEnded),
).pipe(Command.withDescription("Create a workspace, with you as its owner"));

/** The workspace a command needs was not named and could not be guessed. */
class WorkspaceUnclear extends Schema.TaggedError<WorkspaceUnclear>()(
  "WorkspaceUnclear",
  { message: Schema.String },
) {}

const workspace = Flag.String("workspace").pipe(
  Flag.withAlias("w"),
  Flag.withDescription(
    "The workspace to act in (or DURABLEHOOKS_WORKSPACE). Not needed when you are in exactly one",
  ),
  Flag.withFallbackConfig(Config.String("DURABLEHOOKS_WORKSPACE")),
  Flag.withSchema(WorkspaceId),
  Flag.optional,
);

/** The workspace named, or the only one the caller is in. */
const resolveWorkspace = Effect.fnUntraced(function* (
  named: Option.Option<WorkspaceId>,
) {
  if (Option.isSome(named)) {
    return named.value;
  }
  const api = yield* client;
  const all = yield* api.workspaces.list();
  const [only, ...others] = all;
  if (only === undefined) {
    return yield* new WorkspaceUnclear({
      message:
        "You are in no workspace. Create one with `dh workspaces create <name>`.",
    });
  }
  if (others.length > 0) {
    return yield* new WorkspaceUnclear({
      message: [
        "You are in several workspaces. Name one with --workspace:",
        ...all.map(TenancyFormat.workspaceLine),
      ].join("\n"),
    });
  }
  return only.id;
});

const listMembers = Command.make(
  "members",
  { workspace },
  Effect.fn(function* (input) {
    const root = yield* dh;
    const api = yield* client;
    const all = yield* api.workspaces.members({
      params: { workspaceId: yield* resolveWorkspace(input.workspace) },
    });

    if (root.json) {
      return yield* printJson(Schema.Array(Member), all);
    }
    for (const member of all) {
      yield* Console.log(TenancyFormat.memberLine(member));
    }
  }, sessionEnded),
).pipe(Command.withDescription("List the people in a workspace"));

const workspaces = Command.make("workspaces").pipe(
  Command.withDescription(
    "The unit of membership. A workspace owns environments",
  ),
  Command.withSubcommands([listWorkspaces, createWorkspace, listMembers]),
);

const listEnvironments = Command.make(
  "list",
  { workspace },
  Effect.fn(function* (input) {
    const root = yield* dh;
    const api = yield* client;
    const all = yield* api.environments.list({
      params: { workspaceId: yield* resolveWorkspace(input.workspace) },
    });

    if (root.json) {
      return yield* printJson(Schema.Array(Environment), all);
    }
    if (all.length === 0) {
      return yield* Console.log(
        "No environments yet. Create one with `dh environments create <name>`.",
      );
    }
    for (const environment of all) {
      yield* Console.log(TenancyFormat.environmentLine(environment));
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("List a workspace's environments"),
  Command.withAlias("ls"),
);

const createEnvironment = Command.make(
  "create",
  { name, workspace },
  Effect.fn(function* (input) {
    const root = yield* dh;
    const api = yield* client;
    const workspaceId = yield* resolveWorkspace(input.workspace);
    const environment = yield* api.environments.create({
      params: { workspaceId },
      payload: { name: input.name },
    });
    yield* actedOn(`In workspace ${workspaceId}`);

    if (root.json) {
      return yield* printJson(Environment, environment);
    }
    yield* Console.log(TenancyFormat.environmentCreated(environment));
  }, sessionEnded),
).pipe(Command.withDescription("Create an environment in a workspace"));

const environments = Command.make("environments").pipe(
  Command.withDescription(
    "Each environment has its own webhook data and its own ingest address",
  ),
  Command.withAlias("envs"),
  Command.withSubcommands([listEnvironments, createEnvironment]),
);

const listKeys = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const all = yield* api.keys.list({
      params: { environmentId: environmentId },
    });

    if (root.json) {
      return yield* printJson(Schema.Array(ApiKey), all);
    }
    if (all.length === 0) {
      return yield* Console.log("This environment has no API keys.");
    }
    for (const key of all) {
      yield* Console.log(TenancyFormat.keyLine(key));
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("List the environment's API keys"),
  Command.withAlias("ls"),
);

const createKey = Command.make(
  "create",
  { name },
  Effect.fn(function* (input) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const issued = yield* api.keys.issue({
      params: { environmentId: environmentId },
      payload: input,
    });
    yield* actedOnEnvironment(environmentId);

    if (root.json) {
      return yield* printJson(IssuedApiKey, issued);
    }
    yield* Console.log(TenancyFormat.keyIssued(issued));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Create an API key for the environment. Its secret is shown once",
  ),
);

const revokeKey = Command.make(
  "revoke",
  {
    id: Argument.String("key-id").pipe(
      Argument.withDescription("The key to revoke, such as key_01..."),
      Argument.withSchema(ApiKeyId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const key = yield* api.keys.revoke({
      params: { environmentId: environmentId, keyId: id },
    });
    yield* actedOnEnvironment(environmentId);

    if (root.json) {
      return yield* printJson(ApiKey, key);
    }
    yield* Console.log(`Revoked ${key.name} (${key.id}).`);
  }, sessionEnded),
).pipe(Command.withDescription("Revoke an API key, at once and for good"));

const keys = Command.make("keys").pipe(
  Command.withDescription(
    "Credentials for programs. A key works in one environment",
  ),
  Command.withSubcommands([listKeys, createKey, revokeKey]),
);

const activity = Command.make(
  "activity",
  {
    window: Flag.Literals("window", Window.literals).pipe(
      Flag.withDescription("How far back to count"),
      Flag.withDefault(defaultWindow),
    ),
  },
  Effect.fn(function* ({ window }) {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const counted = yield* api.activity.get({
      params: { environmentId: environmentId },
      query: { window },
    });

    if (root.json) {
      return yield* printJson(Activity, counted);
    }
    yield* Console.log(ActivityFormat.summary(counted));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Count what the environment received and delivered lately",
  ),
);

/**
 * Set when `dh listen` is stopped by its user (Ctrl-C), which is how it is
 * meant to end: the run then exits 0, not as an interrupted program.
 */
let stoppedByPerson = false;

/** The JSON form of an `Outcome`, as the relay's contract encodes it. */
const encodeOutcome = Schema.encodeSync(Schema.toCodecJson(Outcome));

/**
 * Says, on stderr, when nothing in the environment's routing is sent by
 * `dh listen`: it would listen and never be given anything. Only a hint,
 * so a routing it cannot read says nothing.
 */
const warnIfNothingGoesHere = Effect.fnUntraced(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
) {
  const applied = yield* api.routing
    .get({ params: { environmentId } })
    .pipe(Effect.option);
  if (Option.isNone(applied)) {
    return;
  }
  const destinations = Object.values(applied.value.definition.destinations);
  if (destinations.some((destination) => destination.via === "listen")) {
    return;
  }
  yield* Console.error(
    [
      "No destination in this environment's routing goes via dh listen, so nothing will be sent here.",
      'Give one `via: "listen"` in durablehooks.config.ts, then run `dh apply`:',
      '  app: { url: "http://localhost:3000/webhooks", via: "listen" },',
    ].join("\n"),
  );
});

const listen = Command.make(
  "listen",
  {
    name: Flag.String("name").pipe(
      Flag.withDescription(
        "What to call this machine (or DURABLEHOOKS_MACHINE). Defaults to the computer's name",
      ),
      Flag.optional,
    ),
    allowHost: Flag.String("allow-host").pipe(
      Flag.withDescription(
        "Also send to this host, not only to this machine (localhost, 127.0.0.0/8, [::1]). Repeat for more than one",
      ),
      Flag.atLeast(0),
    ),
  },
  Effect.fn(function* ({ name, allowHost }) {
    const root = yield* dh;
    const where = yield* target;
    const environmentId = yield* environment;
    const api = yield* client;
    // Once, after the first check has shown the environment is reachable.
    const warnOnce = yield* Effect.cached(
      warnIfNothingGoesHere(api, environmentId),
    );
    // The ordinary call made before each connection: it is where a bad
    // credential or an environment that is not the caller's fails.
    const check = api.relay
      .presence({ params: { environmentId } })
      .pipe(Effect.asVoid, sessionEnded, Effect.andThen(warnOnce));
    const machine = yield* MachineName.current(name);
    const listener = yield* ListenerId.generate.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const label = yield* describe(environmentId);

    const stop = yield* Listen.run(
      {
        apiUrl: where.api.url,
        environmentId,
        token: tokenOf(where.credential),
        listener,
        machine,
        allowHosts: allowHost,
        report: (event) => {
          switch (event._tag) {
            case "Welcomed":
              return Console.error(
                event.again
                  ? "Connected again."
                  : `Listening to ${label}, at ${where.api.url}, as ${machine}. Press Ctrl-C to stop.`,
              );
            case "Lost":
              return Console.error(
                `The connection was lost (${
                  event.ending._tag === "Closed"
                    ? `closed with ${event.ending.code}`
                    : event.ending._tag === "Silent"
                      ? "no answer to the heartbeat"
                      : event.ending.why
                }). Connecting again in ${Math.ceil(event.retryInMillis / 1000)}s.`,
              );
            // Stdout is one line per delivery once it is settled; with
            // --json, the outcome reported, in the contract's encoding.
            case "Settled":
              return Console.log(
                root.json
                  ? JSON.stringify(encodeOutcome(event.report.outcome))
                  : DeliveryFormat.sentLine({
                      deliveryId: event.report.outcome.deliveryId,
                      status: event.status,
                      durationMillis: event.report.outcome.durationMillis,
                      url: event.report.url,
                      outcome: event.report.outcome.outcome,
                    }),
              );
            case "Forgotten":
              return Console.error(
                `The environment has no delivery ${event.deliveryId}, so what came of it was not recorded.`,
              );
          }
        },
      },
      check,
    ).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          stoppedByPerson = true;
        }).pipe(Effect.andThen(Console.error("Stopped listening."))),
      ),
    );
    yield* exitWith(ListenRules.stopMessage(stop));
  }),
).pipe(
  Command.withDescription(
    "Connect this machine to the environment, and send it the deliveries that go via dh listen, until Ctrl-C",
  ),
);

const listenerCommand = Command.make(
  "listener",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const environmentId = yield* environment;
    const api = yield* client;
    const found = yield* api.relay.presence({ params: { environmentId } });

    if (root.json) {
      return yield* printJson(Presence, found);
    }
    yield* Console.log(ListenerFormat.presence(found));
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Say which machine is listening to the environment with `dh listen`, and whether it is online",
  ),
);

/** Prints a message for a failure the user can act on, and exits 1. */
const exitWith = (message: string) =>
  Console.error(message).pipe(
    Effect.andThen(Effect.sync(() => void (process.exitCode = 1))),
  );

dh.pipe(
  Command.withSubcommands([
    send,
    tail,
    requests,
    deliveries,
    activity,
    apply,
    routing,
    login,
    use,
    logout,
    whoami,
    workspaces,
    environments,
    keys,
    listen,
    listenerCommand,
  ]),
  Command.run({ version: "0.0.0" }),
  Effect.catchTags({
    RequestNotFound: (error) =>
      exitWith(`No request ${error.id} in this environment.`),
    DeliveryNotFound: (error) =>
      exitWith(`No delivery ${error.id} in this environment.`),
    ConfigFileError: (error) => exitWith(`${error.path}\n${error.message}`),
    ServiceUnavailable: (error) => exitWith(error.message),
    Unauthorized: (error) =>
      exitWith(
        `${error.message}\nSign in with \`dh login\`, or give a key with --api-key or DURABLEHOOKS_API_KEY.`,
      ),
    SessionEnded: (error) => exitWith(error.message),
    Forbidden: (error) => exitWith(error.message),
    ApiKeyNotFound: (error) =>
      exitWith(`No API key ${error.id} in this environment.`),
    SignInError: (error) => exitWith(error.message),
    TargetUnclear: (error) => exitWith(error.message),
    EnvironmentUnselected: (error) => exitWith(error.message),
    SelectionUnclear: (error) => exitWith(error.message),
    WorkspaceUnclear: (error) => exitWith(error.message),
    SendUsage: (error) => exitWith(error.message),
    ReplayUsage: (error) => exitWith(error.message),
    IngestUnreachable: (error) => exitWith(error.message),
    IngestRefused: (error) => exitWith(error.message),
    HttpClientError: (error) =>
      Effect.flatMap(localStack, (local) => {
        if (error.reason._tag !== "TransportError") {
          return exitWith(error.message);
        }
        const origin = new URL(error.reason.request.url).origin;
        return exitWith(
          origin === local.apiUrl
            ? `Nothing answered at ${origin}.\nStart the local stack with \`bun run dev\`, or name a running one with --api-url.`
            : `Nothing answered at ${origin}.\nCheck the address, or add --local to use the local stack.`,
        );
      }),
  }),
  Effect.provide(FetchHttpClient.layer),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain({
    teardown: (exit, onExit) =>
      stoppedByPerson &&
      Exit.isFailure(exit) &&
      Cause.hasInterruptsOnly(exit.cause)
        ? onExit(0)
        : Runtime.defaultTeardown(exit, onExit),
  }),
);
