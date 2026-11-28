/**
 * The API Worker: serves the management API. Webhook data it gets by asking
 * each environment's object; accounts, workspaces, the directory of
 * environments and API keys it keeps in the control database.
 *
 * It also says where the stack's ingest is served (`/v1/addresses`), from
 * what the stack bound into it (`IngestOrigin.ts`), so clients address
 * ingest from the API they talk to and are never told it another way.
 *
 * Every endpoint is behind `Authentication`. Beside them it serves the
 * sign-in system's own endpoints, and `/device`, which sends a person on to
 * the dashboard to approve `dh login`; those are how a caller gets
 * credentials, so they are not behind it. Also beside them, and
 * authenticated as the API is, is the relay's upgrade
 * (`/v1/environments/<id>/relay`), whose answer is the environment object's
 * raw 101 carrying a WebSocket. Sign-in is on unless
 * `DURABLEHOOKS_AUTH=false`, which `bun run dev` sets: with it off, every
 * request is `Anyone` and may reach any environment, which is right for a
 * stack that only its developer can reach and wrong anywhere else.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  Addresses,
  Api,
  Authentication,
  CurrentPrincipal,
  defaultPageSize,
  defaultWindow,
  ServiceUnavailable,
  Unauthorized,
} from "@durablehooks/api/Api";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import * as Relay from "@durablehooks/api/Relay";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as WorkspaceMembership from "@durablehooks/d1/WorkspaceMembership";
import {
  Environment,
  type EnvironmentGone,
} from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  failAs,
  type PersistenceError,
} from "@durablehooks/kernel/PersistenceError";
import {
  Access,
  Forbidden,
  noEnvironment,
} from "@durablehooks/tenancy/application/Access";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { isSecret } from "@durablehooks/tenancy/domain/ApiKey";
import { Anyone, SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { RuntimeContext, Stage } from "alchemy";
import {
  Config,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import {
  Etag,
  HttpPlatform,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Auth, basePath } from "./Auth.ts";
import * as IngestOrigin from "./IngestOrigin.ts";
import * as WebOrigin from "./WebOrigin.ts";

/**
 * The port this Worker is served on locally: 4401, unless
 * `DURABLEHOOKS_DEV_API_PORT` says otherwise. Tests set it so they can run
 * beside `bun run dev`.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_API_PORT").pipe(
  Config.withDefault(4401),
);

/**
 * The custom domain this Worker is served on: `api.<domain>`, under the domain
 * `DURABLEHOOKS_DOMAIN` names. Unset, as it is locally, in the tests and
 * until the domain's zone is in the account being deployed to, the Worker
 * has only its `workers.dev` address and Alchemy leaves custom domains alone.
 */
const domain = Config.String("DURABLEHOOKS_DOMAIN").pipe(
  Config.map((apex) => `api.${apex}`),
  Config.withDefault(undefined),
);

/**
 * The name this Worker is deployed under. On `prod` it is `api`, so its
 * `workers.dev` address is `api.<account>.workers.dev`, short enough to
 * type and show until there is a domain. On every other stage Alchemy
 * derives one from the stack, the stage and the Worker, so stages in one
 * account never collide. A Worker's props cannot ask for the stage, but
 * Alchemy evaluates them where the stack provides it, so it is read as an
 * optional service. Changing the name replaces the Worker.
 */
const named = Effect.serviceOption(Stage).pipe(
  Effect.map((stage) =>
    Option.contains(stage, "prod") ? { name: "api" } : {},
  ),
);

/** Whether requests must carry credentials. On unless explicitly turned off. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
);

type Unavailable = PersistenceError | EnvironmentClient.EnvironmentUnreachable;

const isUnavailable = (error: unknown): error is Unavailable =>
  Predicate.isTagged(error, "PersistenceError") ||
  Predicate.isTagged(error, "EnvironmentUnreachable");

type Gone = EnvironmentGone;

/** `Forbidden` where the call could fail with `EnvironmentGone`. */
type GoneAs<E> = [Extract<E, Gone>] extends [never] ? never : Forbidden;

/**
 * Reports the ways a store can fail to answer as the API's
 * `ServiceUnavailable`, and an environment that was deleted as one the
 * caller may not reach, exactly as an environment that never existed is
 * answered. Every other error is left as it is.
 */
const unavailable = <A, E, R>(
  call: Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  Exclude<E, Unavailable | Gone> | ServiceUnavailable | GoneAs<E>,
  R
> =>
  call.pipe(
    Effect.tapError((error) =>
      isUnavailable(error)
        ? Effect.logError("a store was unavailable", error)
        : Effect.void,
    ),
    Effect.mapError((error) =>
      isUnavailable(error)
        ? new ServiceUnavailable({
            message: "The service could not be reached. Try again.",
          })
        : Predicate.isTagged(error, "EnvironmentGone")
          ? (noEnvironment as GoneAs<E>)
          : (error as Exclude<E, Unavailable | Gone>),
    ),
  );

/** How long a caller told 503 is asked to wait before trying again. */
const retryAfterSeconds = "1";

/**
 * Every 503 this Worker answers says when to try again: those of the
 * management API, of sign-in, and of the `/device` page alike.
 */
const RetryAfter = HttpRouter.middleware(
  (app) =>
    Effect.map(app, (response) =>
      response.status === 503 && response.headers["retry-after"] === undefined
        ? HttpServerResponse.setHeader(
            response,
            "retry-after",
            retryAfterSeconds,
          )
        : response,
    ),
  { global: true },
);

/** Who the request being handled comes from. */
const caller = Effect.gen(function* () {
  return yield* CurrentPrincipal;
});

/** The token of an `Authorization: Bearer <token>` header, if it is one. */
const bearerToken = (header: string | undefined): Option.Option<string> => {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return Option.fromNullishOr(match?.[1]);
};

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const encodePrincipalHeader = Schema.encodeSync(Relay.PrincipalHeader);

/**
 * A refusal outside the `HttpApi` router, in the shape and status the API
 * gives the same error inside it: the JSON form of the error's Schema.
 */
const refusal = <S extends Schema.Top>(
  schema: S,
  error: S["Type"],
  status: number,
) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(error).pipe(
    Effect.orDie,
    Effect.flatMap((body) => HttpServerResponse.json(body, { status })),
    Effect.orDie,
  );

/**
 * The API Worker by name alone, so another Worker can bind to it without
 * carrying its code: the implementation is the default export, which a
 * bundle that only imports this class leaves out.
 */
export class ApiWorker extends Cloudflare.Worker<
  ApiWorker,
  // Alchemy's own spelling for "no bindings of its own".
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  {}
>()("Api") {}

export default ApiWorker.make(
  Effect.map(named, (named) => ({
    main: import.meta.url,
    dev: { port: devPort },
    ...named,
    domain,
    // Better Auth uses Node's crypto for password hashing.
    compatibility: { flags: ["nodejs_compat"] },
  })),
  Effect.gen(function* () {
    const objects = yield* Environment.from(EnvironmentHost);
    const signIn = yield* signInRequired;
    const web = yield* WebOrigin.webOrigin;
    const ingest = yield* IngestOrigin.ingestOrigin;
    const auth = yield* Auth;
    const db = yield* ControlDatabaseResource.bind;

    // Workspaces are the sign-in system's organizations: it creates them,
    // and membership is read from its tables.
    const WorkspaceRepositoryLive = Layer.effect(
      WorkspaceRepository,
      Effect.gen(function* () {
        const reads = yield* WorkspaceMembership.make;
        const random = yield* SecureRandom.SecureRandom;
        return WorkspaceRepository.of({
          ...reads,
          create: Effect.fn("WorkspaceRepository.create")(
            function* ({ name, owner }) {
              // Better Auth wants a unique slug. Nothing here uses it.
              const slug = `ws-${(yield* random.ulid).toLowerCase()}`;
              const created = yield* auth.api.createOrganization({
                body: { name, slug, userId: owner },
              });
              if (created === null) {
                return yield* Effect.fail("no organization was returned");
              }
              return new Workspace({
                id: WorkspaceId.make(created.id),
                name: created.name,
              });
            },
            failAs("WorkspaceRepository.create"),
            Effect.provide(RuntimeContext.phantom),
          ),
        });
      }),
    );

    const Tenancy = Layer.mergeAll(
      Workspaces.layer,
      Environments.layer,
      ApiKeys.layer,
    ).pipe(
      Layer.provideMerge(Access.layer),
      Layer.provide(
        Layer.mergeAll(
          EnvironmentRepositoryD1.layer,
          ApiKeyRepositoryD1.layer,
          WorkspaceRepositoryLive,
        ),
      ),
      Layer.provide(Layer.succeed(ControlDatabase, db)),
      Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
    );

    /**
     * Says who the request being handled comes from: an API key's holder, a
     * signed-in person (a session cookie or a bearer session token), or,
     * with sign-in off, anyone. `Authentication` and the relay's upgrade
     * both ask here, so credentials are read one way.
     */
    const principals = Effect.gen(function* () {
      const keys = yield* ApiKeys;
      return Effect.gen(function* () {
        if (!signIn) {
          return new Anyone();
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const token = bearerToken(request.headers["authorization"]);

        if (Option.isSome(token) && isSecret(token.value)) {
          const holder = yield* keys
            .authenticate(Redacted.make(token.value))
            .pipe(unavailable);
          if (Option.isNone(holder)) {
            return yield* new Unauthorized({
              message: "This API key is not valid.",
            });
          }
          return holder.value;
        }

        // A session: a cookie from a browser, or a bearer session token.
        const session = yield* auth.getSession().pipe(
          Effect.tapError((error) =>
            Effect.logError("the session could not be read", error),
          ),
          Effect.mapError(
            () =>
              new ServiceUnavailable({
                message: "Sign-in could not be reached. Try again.",
              }),
          ),
        );
        if (session === null) {
          return yield* new Unauthorized({
            message: "Sign in, or send an API key.",
          });
        }
        return new SignedInUser({
          userId: UserId.make(session.user.id),
        });
      }).pipe(Effect.provide(RuntimeContext.phantom));
    });

    const AuthenticationLive = Layer.effect(
      Authentication,
      Effect.map(
        principals,
        (principal) => (handler) =>
          Effect.flatMap(principal, (who) =>
            Effect.provideService(handler, CurrentPrincipal, who),
          ),
      ),
    );

    /**
     * Gives a way to reach the object of an environment, which succeeds only
     * for an environment the caller may reach.
     */
    const reach = Effect.gen(function* () {
      const access = yield* Access;
      return Effect.fnUntraced(function* (params: {
        readonly environmentId: EnvironmentId;
      }) {
        yield* access.toEnvironment(yield* caller, params.environmentId);
        return EnvironmentClient.make(objects, params.environmentId);
      });
    });

    const session = HttpApiBuilder.group(Api, "session", (handlers) =>
      handlers.handle("whoami", () => caller),
    );

    // Only a Worker the stack did not give the ingest origin has none to
    // say, and it cannot be served: nothing would know where to post.
    const addresses = HttpApiBuilder.group(Api, "addresses", (handlers) =>
      handlers.handle("get", () =>
        Option.match(ingest, {
          onNone: () =>
            Effect.fail(
              new ServiceUnavailable({
                message: "This API was not told where ingest is served.",
              }),
            ),
          onSome: (origin) => Effect.succeed(new Addresses({ ingest: origin })),
        }),
      ),
    );

    const workspaces = HttpApiBuilder.group(Api, "workspaces", (handlers) =>
      Effect.gen(function* () {
        const use = yield* Workspaces;
        return handlers
          .handle("list", () =>
            Effect.flatMap(caller, use.list).pipe(unavailable),
          )
          .handle("create", ({ payload }) =>
            Effect.flatMap(caller, (principal) =>
              use.create(principal, payload),
            ).pipe(unavailable),
          )
          .handle("members", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.members(principal, params.workspaceId),
            ).pipe(unavailable),
          );
      }),
    );

    const environments = HttpApiBuilder.group(Api, "environments", (handlers) =>
      Effect.gen(function* () {
        const use = yield* Environments;
        return handlers
          .handle("list", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.list(principal, params.workspaceId),
            ).pipe(unavailable),
          )
          .handle("create", ({ params, payload }) =>
            Effect.flatMap(caller, (principal) =>
              use.create(principal, {
                workspaceId: params.workspaceId,
                name: payload.name,
              }),
            ).pipe(unavailable),
          )
          .handle("get", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.get(principal, params.environmentId),
            ).pipe(unavailable),
          );
      }),
    );

    const keys = HttpApiBuilder.group(Api, "keys", (handlers) =>
      Effect.gen(function* () {
        const use = yield* ApiKeys;
        return handlers
          .handle("list", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.list(principal, params.environmentId),
            ).pipe(unavailable),
          )
          .handle("issue", ({ params, payload }) =>
            Effect.flatMap(caller, (principal) =>
              use.issue(principal, {
                environmentId: params.environmentId,
                name: payload.name,
              }),
            ).pipe(unavailable),
          )
          .handle("revoke", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.revoke(principal, params),
            ).pipe(unavailable),
          );
      }),
    );

    const requests = HttpApiBuilder.group(Api, "requests", (handlers) =>
      Effect.gen(function* () {
        const environment = yield* reach;
        return handlers
          .handle("list", ({ params, query }) =>
            environment(params).pipe(
              Effect.flatMap((object) =>
                object.listRequests({
                  ...query,
                  limit: query.limit ?? defaultPageSize,
                }),
              ),
              unavailable,
            ),
          )
          .handle("get", ({ params }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.getRequest(params.requestId)),
              unavailable,
            ),
          )
          .handle("deliveries", ({ params }) =>
            environment(params).pipe(
              Effect.flatMap((object) =>
                object.requestDeliveries(params.requestId),
              ),
              unavailable,
            ),
          )
          .handle("replay", ({ params, payload }) =>
            environment(params).pipe(
              Effect.flatMap((object) =>
                object.replayRequest(
                  params.requestId,
                  payload.destination ?? null,
                ),
              ),
              unavailable,
            ),
          );
      }),
    );

    const deliveries = HttpApiBuilder.group(Api, "deliveries", (handlers) =>
      Effect.gen(function* () {
        const environment = yield* reach;
        return handlers
          .handle("list", ({ params, query }) =>
            environment(params).pipe(
              Effect.flatMap((object) =>
                object.listDeliveries({
                  ...query,
                  limit: query.limit ?? defaultPageSize,
                }),
              ),
              unavailable,
            ),
          )
          .handle("count", ({ params, query }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.countDeliveries(query)),
              unavailable,
            ),
          )
          .handle("get", ({ params }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.getDelivery(params.deliveryId)),
              unavailable,
            ),
          )
          .handle("replay", ({ params }) =>
            environment(params).pipe(
              Effect.flatMap((object) =>
                object.replayDelivery(params.deliveryId),
              ),
              unavailable,
            ),
          )
          .handle("replayMatching", ({ params, payload }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.replayDeliveries(payload)),
              unavailable,
            ),
          );
      }),
    );

    const activity = HttpApiBuilder.group(Api, "activity", (handlers) =>
      Effect.gen(function* () {
        const environment = yield* reach;
        return handlers.handle("get", ({ params, query }) =>
          environment(params).pipe(
            Effect.flatMap((object) =>
              object.activity(query.window ?? defaultWindow),
            ),
            unavailable,
          ),
        );
      }),
    );

    const routing = HttpApiBuilder.group(Api, "routing", (handlers) =>
      Effect.gen(function* () {
        const environment = yield* reach;
        return handlers
          .handle("get", ({ params }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.getRouting()),
              unavailable,
            ),
          )
          .handle("apply", ({ params, payload }) =>
            environment(params).pipe(
              Effect.flatMap((object) => object.applyRouting(payload)),
              unavailable,
            ),
          );
      }),
    );

    const relay = HttpApiBuilder.group(Api, "relay", (handlers) =>
      Effect.gen(function* () {
        const environment = yield* reach;
        return handlers.handle("presence", ({ params }) =>
          environment(params).pipe(
            Effect.flatMap((object) => object.presence()),
            unavailable,
          ),
        );
      }),
    );

    /**
     * The relay's socket (docs/relay.md, section 4). Beside the `HttpApi`
     * router, since its answer is the object's raw 101 carrying the socket,
     * but authenticated as every endpoint is: the principal is resolved as
     * `Authentication` resolves it, and access to the environment is
     * checked before the object is called, so a stranger never wakes one.
     * The object is told who was let in by a header set here, which
     * replaces any of that name the caller sent.
     */
    const relaySocket = HttpRouter.use((router) =>
      Effect.gen(function* () {
        const principal = yield* principals;
        const access = yield* Access;
        yield* router.add(
          "GET",
          "/v1/environments/:environmentId/relay",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const { environmentId: param } = yield* HttpRouter.params;
            const environmentId = decodeEnvironmentId(param);
            if (Option.isNone(environmentId)) {
              return yield* HttpServerResponse.json(
                {
                  _tag: "BadRequest",
                  message: "Not an environment's identifier.",
                },
                { status: 400 },
              );
            }
            const who = yield* principal;
            yield* access
              .toEnvironment(who, environmentId.value)
              .pipe(unavailable);
            if (request.headers["upgrade"]?.toLowerCase() !== "websocket") {
              return yield* HttpServerResponse.json(
                {
                  _tag: "UpgradeRequired",
                  message:
                    "The relay is a WebSocket: connect with `dh listen`.",
                },
                { status: 426 },
              );
            }
            const forwarded = request.modify({
              headers: {
                ...request.headers,
                [Relay.principalHeader]: encodePrincipalHeader(who),
              },
            });
            return yield* EnvironmentClient.make(objects, environmentId.value)
              .relay(forwarded)
              .pipe(
                Effect.tapError((error) =>
                  Effect.logError(
                    "the relay could not reach the object",
                    error,
                  ),
                ),
                Effect.mapError(
                  () =>
                    new ServiceUnavailable({
                      message: "The service could not be reached. Try again.",
                    }),
                ),
              );
          }).pipe(
            Effect.withSpan("ApiWorker.relay"),
            Effect.catchTags({
              Unauthorized: (error) => refusal(Unauthorized, error, 401),
              Forbidden: (error) => refusal(Forbidden, error, 403),
              ServiceUnavailable: (error) =>
                refusal(ServiceUnavailable, error, 503),
            }),
            Effect.provide(RuntimeContext.phantom),
          ),
        );
      }),
    );

    // Better Auth serves its own endpoints: sign-up, sign-in, sign-out, and
    // the device codes `dh login` asks for.
    const signInRoutes = HttpRouter.add("*", `${basePath}/*`, auth.fetch);
    // Where `dh login` sends a person. The page that approves a code is the
    // dashboard's, on the web Worker's origin, so they are sent on there
    // with the code. Outside `Authentication`: it is how they sign in.
    const devicePage = HttpRouter.add(
      "GET",
      DeviceAuthorization.pagePath,
      Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
        Option.match(web, {
          // Only a Worker the stack did not give the web origin: there is
          // nowhere to send anyone.
          onNone: () =>
            HttpServerResponse.empty({
              status: 503,
              headers: { "cache-control": "no-store" },
            }),
          onSome: (origin) =>
            HttpServerResponse.redirect(
              WebOrigin.devicePage(origin, new URL(request.url, origin).search),
              { status: 302, headers: { "cache-control": "no-store" } },
            ),
        }),
      ),
    );

    return {
      fetch: Layer.mergeAll(
        HttpApiBuilder.layer(Api),
        signInRoutes,
        devicePage,
        relaySocket,
        RetryAfter,
      ).pipe(
        Layer.provide([
          relay,
          session,
          addresses,
          workspaces,
          environments,
          keys,
          requests,
          deliveries,
          activity,
          routing,
        ]),
        Layer.provide(AuthenticationLive),
        Layer.provide(Tenancy),
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(
    Effect.provide(Auth.layer),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
  ),
);
