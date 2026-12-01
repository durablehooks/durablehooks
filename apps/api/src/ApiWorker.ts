/**
 * The API Worker: serves the management API. Webhook data it gets by asking
 * each environment's object; accounts, workspaces, the directory of
 * environments and API keys it keeps in the control database.
 *
 * It also says where the stack's ingest is served (`/v1/addresses`), from
 * what the stack bound into it (`IngestOrigin.ts`), so clients address
 * ingest from the API they talk to and are never told it another way; and
 * its own address, for the dashboard to tell `dh` (`--api-url`).
 *
 * Every endpoint is behind `Authentication`, which asks `Principals.ts` who
 * is calling. Beside them it serves the sign-in system's own endpoints, and
 * `/device`, which sends a person on to the dashboard to approve
 * `dh login`; those are how a caller gets credentials, so they are not
 * behind it. Also beside them, and authenticated as the API is, is the
 * relay's upgrade (`RelayUpgrade.ts`), whose answer is the environment
 * object's raw 101 carrying a WebSocket, for a listener or a watcher; one
 * let in by a session cookie must come from the dashboard's origin
 * (`TrustedOrigins.ts`). A store that cannot answer for now
 * is a 503 with `Retry-After` (`Unavailable.ts`, `RetryAfter.ts`); one that
 * failed for good is a 500. An environment's secrets are the object's to
 * keep: this Worker passes a secret on as it arrived, `Redacted`, says who
 * set it (`SetBy.ts`), and sends every answer under a secret's path
 * `no-store` (`NoStore.ts`). This file is the wiring. Sign-in is on unless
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
  DestinationSecret,
  defaultPageSize,
  defaultWindow,
  ServiceUnavailable,
} from "@durablehooks/api/Api";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import { checkOf, checksOf } from "@durablehooks/api/CheckAgain";
import { refusedVerify } from "@durablehooks/api/SourcesVerify";
import { receivedOf } from "@durablehooks/api/TestEvents";
import { detailOf, pageOf } from "@durablehooks/api/Verdicts";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as WorkspaceRepositoryD1 from "@durablehooks/d1/WorkspaceRepositoryD1";
import {
  Environment,
  EnvironmentGone,
} from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import {
  Access,
  noEnvironment,
} from "@durablehooks/tenancy/application/Access";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import type { SecretRecord } from "@durablehooks/signatures/domain/SecretRecord";
import { RuntimeContext, Stage } from "alchemy";
import { Config, Effect, Layer, Option, Schema } from "effect";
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
import * as NoStore from "./NoStore.ts";
import * as Principals from "./Principals.ts";
import * as RelayUpgrade from "./RelayUpgrade.ts";
import * as RetryAfter from "./RetryAfter.ts";
import { setBy } from "./SetBy.ts";
import { unavailable } from "./Unavailable.ts";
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

const isGone = Schema.is(EnvironmentGone);

/** Whether requests must carry credentials. On unless explicitly turned off. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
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
    // This Worker's own address, as `Auth.ts` reads it, for `dh --api-url`.
    // While the stack is planned there is none.
    const ownUrl = yield* (yield* Cloudflare.Worker.URL).pipe(
      Effect.provide(RuntimeContext.phantom),
    );
    const own =
      typeof ownUrl === "string" && ownUrl !== ""
        ? WebOrigin.toOrigin(ownUrl)
        : null;
    const auth = yield* Auth;
    const db = yield* ControlDatabaseResource.bind;

    // Workspaces are the sign-in system's organizations: it creates them,
    // and membership is read from its tables.
    const WorkspaceRepositoryLive = WorkspaceRepositoryD1.layer({
      create: (body) =>
        auth.api
          .createOrganization({ body })
          .pipe(Effect.provide(RuntimeContext.phantom)),
    });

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

    const principals = { signIn, auth };

    const AuthenticationLive = Layer.effect(
      Authentication,
      Effect.map(
        Principals.make(principals),
        (principal) => (handler) =>
          Effect.flatMap(principal, (who) =>
            Effect.provideService(handler, CurrentPrincipal, who),
          ),
      ),
    );

    /**
     * Gives `onEnvironment`, which runs `f` on the object of the
     * environment in `params`, only once the caller is known to be allowed
     * to reach it, and reports a store that could not answer as 503. An
     * environment that was deleted is answered exactly as one that never
     * existed: `Forbidden`, as `Access` answers for an identifier nobody
     * may reach.
     */
    const reach = Effect.gen(function* () {
      const access = yield* Access;
      return <A, E, R>(
        params: { readonly environmentId: EnvironmentId },
        f: (object: EnvironmentClient.Client) => Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          yield* access.toEnvironment(yield* caller, params.environmentId);
          return yield* f(
            EnvironmentClient.make(objects, params.environmentId),
          ).pipe(Effect.catchIf(isGone, () => Effect.fail(noEnvironment)));
        }).pipe(unavailable);
    });

    /** Who the request being handled comes from. */
    const caller = Effect.service(CurrentPrincipal);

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
          onSome: (origin) =>
            Effect.succeed(new Addresses({ ingest: origin, api: own })),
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
          .handle("local", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.local(principal, params.workspaceId),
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
        const onEnvironment = yield* reach;
        // A request's verdict is kept with its check as JSON; the API
        // types the check (`Verdicts.ts`).
        return (
          handlers
            .handle("list", ({ params, query }) =>
              onEnvironment(params, (object) =>
                object
                  .listRequests({
                    ...query,
                    limit: query.limit ?? defaultPageSize,
                  })
                  .pipe(Effect.flatMap(pageOf)),
              ),
            )
            .handle("get", ({ params }) =>
              onEnvironment(params, (object) =>
                object
                  .getRequest(params.requestId)
                  .pipe(Effect.flatMap(detailOf)),
              ),
            )
            .handle("deliveries", ({ params }) =>
              onEnvironment(params, (object) =>
                object.requestDeliveries(params.requestId),
              ),
            )
            // Checking held requests again: the check is typed as a
            // request's is (`CheckAgain.ts`).
            .handle("verify", ({ params }) =>
              onEnvironment(params, (object) =>
                object
                  .verifyRequest(params.requestId)
                  .pipe(Effect.flatMap(checkOf)),
              ),
            )
            .handle("verifyHeld", ({ params, payload }) =>
              onEnvironment(params, (object) =>
                object.verifyRequests(payload).pipe(Effect.flatMap(checksOf)),
              ),
            )
            .handle("replay", ({ params, payload }) =>
              onEnvironment(params, (object) =>
                object.replayRequest(
                  params.requestId,
                  payload.destination ?? null,
                ),
              ),
            )
        );
      }),
    );

    const deliveries = HttpApiBuilder.group(Api, "deliveries", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("list", ({ params, query }) =>
            onEnvironment(params, (object) =>
              object.listDeliveries({
                ...query,
                limit: query.limit ?? defaultPageSize,
              }),
            ),
          )
          .handle("count", ({ params, query }) =>
            onEnvironment(params, (object) => object.countDeliveries(query)),
          )
          .handle("get", ({ params }) =>
            onEnvironment(params, (object) =>
              object.getDelivery(params.deliveryId),
            ),
          )
          .handle("replay", ({ params }) =>
            onEnvironment(params, (object) =>
              object.replayDelivery(params.deliveryId),
            ),
          )
          .handle("replayMatching", ({ params, payload }) =>
            onEnvironment(params, (object) => object.replayDeliveries(payload)),
          );
      }),
    );

    const activity = HttpApiBuilder.group(Api, "activity", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers.handle("get", ({ params, query }) =>
          onEnvironment(params, (object) =>
            object.activity(query.window ?? defaultWindow),
          ),
        );
      }),
    );

    const routing = HttpApiBuilder.group(Api, "routing", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        // A source's `verify` the registry refuses is refused once the
        // caller may reach the environment, naming the source, before the
        // object is asked; the object checks too.
        const checked = (definition: RoutingDefinition) =>
          Option.match(refusedVerify(definition), {
            onSome: Effect.fail,
            onNone: () => Effect.void,
          });
        return handlers
          .handle("get", ({ params }) =>
            onEnvironment(params, (object) => object.getRouting()),
          )
          .handle("apply", ({ params, payload }) =>
            onEnvironment(params, (object) =>
              Effect.andThen(checked(payload), object.applyRouting(payload)),
            ),
          );
      }),
    );

    const relay = HttpApiBuilder.group(Api, "relay", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers.handle("presence", ({ params }) =>
          onEnvironment(params, (object) => object.presence()),
        );
      }),
    );

    /** A destination's secret as the API answers it. */
    const destinationSecret = (revealed: {
      readonly secret: DestinationSecret["secret"];
      readonly record: SecretRecord;
    }) =>
      new DestinationSecret({
        destination: revealed.record.name,
        secret: revealed.secret,
        lastFour: revealed.record.lastFour,
        setAt: revealed.record.setAt,
        setBy: revealed.record.setBy,
      });

    const secrets = HttpApiBuilder.group(Api, "secrets", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("list", ({ params }) =>
            onEnvironment(params, (object) => object.listSecrets()),
          )
          .handle("setSource", ({ params, payload }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.setSourceSecret({
                  source: params.source,
                  secret: payload.secret,
                  keepPreviousSeconds: payload.keepPreviousSeconds ?? 0,
                  setBy: setBy(who),
                }),
              ),
            ),
          )
          .handle("removeSource", ({ params }) =>
            onEnvironment(params, (object) =>
              object.removeSourceSecret(params.source),
            ),
          )
          .handle("revealDestination", ({ params }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object
                  .revealDestinationSecret(params.destination, setBy(who))
                  .pipe(Effect.map(destinationSecret)),
              ),
            ),
          )
          .handle("rollDestination", ({ params, payload }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object
                  .rollDestinationSecret({
                    destination: params.destination,
                    keepPreviousSeconds: payload.keepPreviousSeconds ?? 0,
                    setBy: setBy(who),
                  })
                  .pipe(Effect.map(destinationSecret)),
              ),
            ),
          );
      }),
    );

    const sources = HttpApiBuilder.group(Api, "sources", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("list", ({ params }) =>
            onEnvironment(params, (object) => object.sources()),
          )
          .handle("test", ({ params, payload }) =>
            onEnvironment(params, (object) =>
              object
                .testEvent({
                  source: params.source,
                  headers: payload.headers ?? {
                    "content-type": "application/json",
                  },
                  body: new TextEncoder().encode(payload.body),
                  fault: payload.fault ?? null,
                })
                .pipe(
                  Effect.flatMap((received) =>
                    receivedOf(received, payload.fault ?? null),
                  ),
                ),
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
        // The dashboard's origin only: an operator's page has no business
        // on a tenant's relay.
        RelayUpgrade.layer(objects, principals, Option.toArray(web)),
        RetryAfter.layer,
        NoStore.layer,
      ).pipe(
        Layer.provide([
          relay,
          secrets,
          sources,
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
    Effect.provide(Cloudflare.SecretsStore.ReadSecretBinding),
  ),
);
