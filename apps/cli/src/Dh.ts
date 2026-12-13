/**
 * The `dh` command itself, and what every subcommand is given by it: the
 * flags they share, where they go (`target`, `Target.ts`), a client of the
 * API contract for there, the environment they act on, and how they print.
 *
 * Each command lives in a module of its own under `commands/`, and reads
 * these by `yield* dh` and the effects below. `main.ts` puts them together
 * and runs them.
 *
 * Two rules every command keeps, and the helpers here are how:
 *
 * - Stdout is only the result. `--json` prints it exactly as the API
 *   encodes it (`show`, with the schema the endpoint answers with); a
 *   command that changes something says where on stderr (`actedOn`).
 * - A 401 for a stored session is "your session has ended" (`sessionEnded`).
 */
import { Api } from "@durablehooks/api/Api";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import {
  Config,
  Console,
  Effect,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { HttpClient, HttpClientRequest } from "effect/http";
import { type HttpApiEndpoint, HttpApiClient } from "effect/http-api";
import * as Credentials from "./Credentials.ts";
import * as Target from "./Target.ts";
import * as TenancyFormat from "./TenancyFormat.ts";
import * as Unavailable from "./Unavailable.ts";

/**
 * Where `alchemy dev` serves the API Worker. The CLI reads the variable the
 * stack does, so a stack moved to another port is still the local one.
 * Where the local ingest is, the local API says, as a hosted one does.
 */
export const localStack = Effect.gen(function* () {
  const api = yield* Config.Number("DURABLEHOOKS_DEV_API_PORT").pipe(
    Config.withDefault(4401),
  );
  return { apiUrl: `http://localhost:${api}` };
}).pipe(Effect.orDie);

/** The hosted service's API: where `dh` goes when nothing says otherwise. */
export const hostedApiUrl = "https://api.durablehooks.com";

/**
 * The local stack and the hosted API, which `Target.ts` chooses between.
 * `DURABLEHOOKS_HOSTED_API_URL` moves the hosted API for the tests, as
 * `DURABLEHOOKS_DEV_API_PORT` moves the local stack, so a `dh` under test
 * that is told nothing never reaches the real service.
 */
export const places = Effect.gen(function* () {
  const local = yield* localStack;
  const hosted = yield* Config.String("DURABLEHOOKS_HOSTED_API_URL").pipe(
    Config.withDefault(hostedApiUrl),
  );
  return { localUrl: local.apiUrl, hostedUrl: hosted.replace(/\/+$/, "") };
}).pipe(Effect.orDie);

export const dh = Command.make("dh").pipe(
  Command.withSharedFlags({
    apiUrl: Flag.String("api-url").pipe(
      Flag.withDescription(
        `API address (default: from dh login, else ${hostedApiUrl}) [$DURABLEHOOKS_API_URL]`,
      ),
      Flag.withFallbackConfig(Config.String("DURABLEHOOKS_API_URL")),
      Flag.optional,
    ),
    local: Flag.Boolean("local").pipe(
      Flag.withDescription(
        "Use the dev stack on this machine for this command",
      ),
      Flag.withDefault(false),
    ),
    environment: Flag.String("environment").pipe(
      Flag.withAlias("e"),
      Flag.withDescription(
        "Environment to act on (default: the API key's, else from dh use) [$DURABLEHOOKS_ENVIRONMENT]",
      ),
      Flag.withFallbackConfig(Config.String("DURABLEHOOKS_ENVIRONMENT")),
      Flag.withSchema(EnvironmentId),
      Flag.optional,
    ),
    apiKey: Flag.Redacted("api-key").pipe(
      Flag.withDescription(
        "API key to use instead of your session [$DURABLEHOOKS_API_KEY]",
      ),
      Flag.withFallbackConfig(Config.Redacted("DURABLEHOOKS_API_KEY")),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the result as JSON"),
      Flag.withDefault(false),
    ),
  }),
  Command.withDescription("Durablehooks from the command line"),
);

/** The API, credential and environment this command goes to. */
export const target = Effect.gen(function* () {
  const root = yield* dh;
  return yield* Effect.fromResult(
    Target.resolve(root, yield* Credentials.load, yield* places),
  );
});

/**
 * The API that `dh login`, `dh logout` and `dh use` mean, which may be
 * remembered rather than current: see `Target.remembered`.
 */
export const rememberedApi = Effect.gen(function* () {
  const root = yield* dh;
  return yield* Effect.fromResult(
    Target.remembered(root, yield* Credentials.load, yield* places),
  );
});

export const clientFor = (
  apiUrl: string,
  token: Option.Option<Redacted.Redacted>,
) =>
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
export type ApiClient = Effect.Success<ReturnType<typeof clientFor>>;

export const tokenOf = (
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

/** Keep the API and credential paired even if another command changes the selection. */
export const clientAt = (where: Target.Target) =>
  clientFor(where.api.url, tokenOf(where.credential));

/** A client of the API this command goes to, sending its credential. */
export const client = Effect.flatMap(target, clientAt);

/** The environment a target's choice comes to. */
export const environmentOf = Effect.fnUntraced(function* (
  where: Target.Target,
) {
  const choice = where.environment;
  switch (choice._tag) {
    case "Named":
    case "Selected":
      return choice.id;
    case "Local":
      return localEnvironment;
    case "OfKey": {
      const api = yield* clientAt(where);
      const who = yield* api.session.whoami();
      return yield* Effect.fromResult(Target.keyEnvironment(where, who));
    }
    case "Unselected":
      return yield* Target.unselected(where);
  }
});

/** The environment this command acts on. */
export const environment = Effect.flatMap(target, environmentOf);

/** An environment by name if the API will say it, else by identifier. */
export const describe = Effect.fnUntraced(function* (
  environmentId: EnvironmentId,
  selected?: ApiClient,
) {
  const api = selected ?? (yield* client);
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
 * The line that says where a change was made:
 * `→ staging (env_01...) at https://api.example.com`, or with no place
 * the API alone.
 */
export const whereLine = (apiUrl: string, place?: string): string =>
  place === undefined ? `→ ${apiUrl}` : `→ ${place} at ${apiUrl}`;

/**
 * Says, on stderr, where a change was made (`whereLine`). Stdout keeps
 * only the result, so `--json` output is unchanged.
 */
export const actedOn = Effect.fnUntraced(function* (place?: string) {
  const { api } = yield* target;
  yield* Console.error(whereLine(api.url, place));
});

export const actedOnEnvironment = Effect.fnUntraced(function* (
  environmentId: EnvironmentId,
) {
  yield* actedOn(yield* describe(environmentId));
});

/** A stored session the API no longer accepts. */
export class SessionEnded extends Schema.TaggedError<SessionEnded>()(
  "SessionEnded",
  { message: Schema.String },
) {}

const isUnauthorized = (error: unknown) =>
  Predicate.isTagged(error, "Unauthorized");

/**
 * Turns the API's 401 into "your session has ended" when the credential
 * sent to `apiUrl` was a session `dh login` stored: it expired, or was
 * ended elsewhere. For a command whose calls do not carry its target's
 * credential, such as `dh use` after `dh use local`.
 */
export const sessionEndedFor =
  (apiUrl: string, sent: Target.Credential) =>
  <A, E, R>(
    self: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | SessionEnded, R> =>
    self.pipe(
      Effect.catchIf(
        isUnauthorized,
        (error): Effect.Effect<never, E | SessionEnded> =>
          sent._tag === "Session"
            ? Effect.fail(
                new SessionEnded({
                  message: `Session ended for ${apiUrl}. Log in again: dh login`,
                }),
              )
            : Effect.fail(error),
      ),
    );

/** `sessionEndedFor` the command's own target, which its calls carry. */
export const sessionEnded = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.catchIf(isUnauthorized, (error) =>
      Effect.flatMap(target, (where) =>
        sessionEndedFor(where.api.url, where.credential)(Effect.fail(error)),
      ),
    ),
  );

/**
 * Prints a value as JSON, in the encoding `schema` gives it. Encoding a
 * value this program holds cannot fail unless the schema is wrong, so a
 * failure is a defect, never a message to the person.
 */
export const printJson = <S extends Schema.Top>(
  schema: S,
  value: S["Type"],
): Effect.Effect<void, never, S["EncodingServices"]> =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.orDie,
    Effect.flatMap((json) => Console.log(JSON.stringify(json, null, 2))),
  );

/**
 * Prints a command's result: as `schema` encodes it with `--json`, else as
 * `render` puts it for a person.
 */
export const show = <S extends Schema.Top, E = never, R = never>(
  schema: S,
  value: S["Type"],
  render: (value: S["Type"]) => string | Effect.Effect<string, E, R>,
) =>
  Effect.gen(function* () {
    const root = yield* dh;
    if (root.json) {
      return yield* printJson(schema, value);
    }
    const rendered = render(value);
    yield* Console.log(Effect.isEffect(rendered) ? yield* rendered : rendered);
  });

/**
 * The schema an endpoint answers with, which is what `--json` prints a
 * result in, so the output is the API's own encoding by construction.
 * Every endpoint of the contract has exactly one.
 */
export const answerOf = <
  Endpoint extends HttpApiEndpoint.Constraint & {
    readonly success: ReadonlySet<Schema.Top>;
  },
>(
  endpoint: Endpoint,
): HttpApiEndpoint.Success<Endpoint> => {
  const [schema, ...others] = endpoint.success;
  if (schema === undefined || others.length > 0) {
    throw new Error(
      `${endpoint.identifier} does not answer with exactly one schema.`,
    );
  }
  // The set is typed loosely; the phantom type is the one it holds.
  return schema as unknown as HttpApiEndpoint.Success<Endpoint>;
};

/** A name for people to read, for what a command creates. */
export const nameArgument = Argument.String("name").pipe(
  Argument.withDescription("Display name"),
  Argument.withSchema(DisplayName),
);

/** The workspace a command acts in, when the caller is in more than one. */
export const workspaceFlag = Flag.String("workspace").pipe(
  Flag.withAlias("w"),
  Flag.withDescription(
    "Workspace to act in, if you are in several [$DURABLEHOOKS_WORKSPACE]",
  ),
  Flag.withFallbackConfig(Config.String("DURABLEHOOKS_WORKSPACE")),
  Flag.withSchema(WorkspaceId),
  Flag.optional,
);
