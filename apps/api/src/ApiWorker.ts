/**
 * The API Worker: serves the management API. Webhook data it gets by asking
 * each environment's object; accounts, workspaces, the directory of
 * environments, API keys and each person's saved views it keeps in the
 * control database.
 *
 * It also says where the stack's ingest is served (`/v1/addresses`), from
 * what the stack bound into it (`IngestOrigin.ts`), so clients address
 * ingest from the API they talk to and are never told it another way; and
 * its own address, for the dashboard to tell `dh` (`--api-url`).
 *
 * Invitations into a workspace (`Invitations`) are served only on a
 * deployment that sends mail: elsewhere each of their endpoints answers 404
 * `MailOff`. Their rules are `Access`'s; writing one is the sign-in
 * system's, through its server API, as the person asking (the request's
 * own credentials), since its own endpoints for them are not served
 * (`Auth.ts`). Inviting, and sending an invitation again, is also limited
 * per client address (`ClientLimits`): the sign-in system's limits cover
 * only its own endpoints.
 *
 * Every endpoint is behind `Authentication`, which asks `Principals.ts` who
 * is calling, but one: `/v1/sign-in`, which says how this deployment signs
 * people in (whether it sends mail, whether passkeys are offered), for a screen shown before anyone has
 * signed in. Beside them it serves the sign-in system's own endpoints, and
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
 * `no-store` (`NoStore.ts`). Routing whose destination the cloud would
 * send to an address that is not public is refused when it is applied or
 * connected (`DestinationAddress.ts`), unless `DURABLEHOOKS_DESTINATIONS=any`, which
 * only a local stack may say. With billing on (`DURABLEHOOKS_BILLING`), a
 * workspace is held to its plan's limits before anything is added
 * (`PlanLimits.ts`), and what it used in the period is read from the
 * ledger, the Usage database, which this Worker binds for that alone
 * (`WorkspaceUsage.ts`). This file is the wiring. Sign-in is on unless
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
  SignInMethods,
  TooManyRequests,
} from "@durablehooks/api/Api";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import {
  AlertsView,
  MailNotOffered,
  type MailOffered,
} from "@durablehooks/api/Alerts";
import type { AlertSettings } from "@durablehooks/alerts/domain/AlertSettings";
import * as WebhookUrl from "@durablehooks/alerts/domain/WebhookUrl";
import { checkOf, checksOf } from "@durablehooks/api/CheckAgain";
import * as Connections from "@durablehooks/api/Connections";
import type { ConnectPayload } from "@durablehooks/api/Connections";
import * as RequestFields from "@durablehooks/api/RequestFields";
import * as RequestSearch from "@durablehooks/api/RequestSearch";
import { refusedVerify } from "@durablehooks/api/SourcesVerify";
import { Plans } from "@durablehooks/billing/application/Plans";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import { receivedOf } from "@durablehooks/api/TestEvents";
import { timelineOf } from "@durablehooks/api/Timeline";
import { detailOf, pageOf } from "@durablehooks/api/Verdicts";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import * as ClientLimitsD1 from "@durablehooks/d1/ClientLimitsD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as InvitationMailRepositoryD1 from "@durablehooks/d1/InvitationMailRepositoryD1";
import * as InvitationRepositoryD1 from "@durablehooks/d1/InvitationRepositoryD1";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import * as SavedViewRepositoryD1 from "@durablehooks/d1/SavedViewRepositoryD1";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as UsageDatabaseResource from "@durablehooks/d1/UsageDatabaseResource";
import * as WorkspacePlanRepositoryD1 from "@durablehooks/d1/WorkspacePlanRepositoryD1";
import * as WorkspaceRepositoryD1 from "@durablehooks/d1/WorkspaceRepositoryD1";
import * as WorkspaceSizesD1 from "@durablehooks/d1/WorkspaceSizesD1";
import { Environment } from "@durablehooks/environment/Environment";
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import { Notices } from "@durablehooks/notices/application/Notices";
import * as QueuedNotices from "@durablehooks/notices-queue/QueuedNotices";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import {
  Access,
  noEnvironment,
} from "@durablehooks/tenancy/application/Access";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { InvitationMails } from "@durablehooks/tenancy/application/InvitationMails";
import { Invitations } from "@durablehooks/tenancy/application/Invitations";
import { Mailer } from "@durablehooks/tenancy/application/Mailer";
import { SavedViews } from "@durablehooks/tenancy/application/SavedViews";
import { MailOff } from "@durablehooks/tenancy/application/SignUpAllowlist";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import type { SecretRecord } from "@durablehooks/signatures/domain/SecretRecord";
import { RuntimeContext, Stage } from "alchemy";
import {
  Config,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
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
import { clientAddress } from "./ClientAddress.ts";
import * as PlanLimits from "./PlanLimits.ts";
import * as IngestOrigin from "./IngestOrigin.ts";
import * as NoStore from "./NoStore.ts";
import * as Principals from "./Principals.ts";
import * as RelayUpgrade from "./RelayUpgrade.ts";
import * as RetryAfter from "./RetryAfter.ts";
import { setBy } from "./SetBy.ts";
import { unavailable } from "./Unavailable.ts";
import * as WebOrigin from "./WebOrigin.ts";
import * as Payments from "./Payments.ts";
import * as PolarWebhook from "./PolarWebhook.ts";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import * as Polar from "@durablehooks/polar/Polar";
import { BillingQueue } from "@durablehooks/environment/BillingQueueResource";
import * as WorkspaceUsage from "./WorkspaceUsage.ts";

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

/** How many invitations one client address may send in a minute. */
const invitesPerMinute = 10;

/** What every invitation endpoint answers on a deployment with no mail. */
const noInvitations = new MailOff({
  message: "Invitations need mail, which is off on this deployment.",
});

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
  Effect.map(Effect.all([named, ErrorTail.props]), ([named, tail]) => ({
    main: import.meta.url,
    // Its traces go to the notifier, which tells of the errors in them.
    ...tail,
    dev: { port: devPort },
    ...named,
    domain,
    // Better Auth uses Node's crypto for password hashing.
    compatibility: { flags: ["nodejs_compat"] },
  })),
  Effect.gen(function* () {
    const objects = yield* Environment.from(EnvironmentHost);
    const signIn = yield* signInRequired;
    // Which destination URLs routing may name: public addresses only,
    // unless a local stack says `any` (`DestinationAddress.reach`).
    const destinations = yield* DestinationAddress.reach;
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
    // Read here, so Alchemy binds both to the deployed Worker. Off with
    // sign-in off, whatever `DURABLEHOOKS_BILLING` says.
    const billing = yield* BillingSettings.enabled;
    const catalog = yield* BillingSettings.catalog;
    // The ledger, for what a workspace used; read nowhere else here.
    const usage = yield* UsageDatabaseResource.bind;
    // The notices queue, bound once: Better Auth's hooks and the relay's
    // upgrade both send on it.
    const notices = yield* Notices;

    // Workspaces are the sign-in system's organizations: it creates them,
    // and membership is read from its tables.
    const WorkspaceRepositoryLive = WorkspaceRepositoryD1.layer({
      create: (body) =>
        auth.api
          .createOrganization({ body })
          .pipe(Effect.provide(RuntimeContext.phantom)),
    });

    /**
     * The request being answered, as the sign-in system reads a caller:
     * its headers, which carry the session cookie or bearer token
     * `Authentication` already accepted. An invitation is written as that
     * person, by the sign-in system's own rules, after `Access` said yes.
     */
    const asCaller = <A, E>(
      call: (headers: Headers) => Effect.Effect<A, E, RuntimeContext>,
    ) =>
      Effect.gen(function* () {
        const request = yield* Effect.serviceOption(
          HttpServerRequest.HttpServerRequest,
        );
        if (Option.isNone(request)) {
          return yield* Effect.die(
            new Error("an invitation is written only in answer to a request"),
          );
        }
        return yield* call(new Headers(Object.entries(request.value.headers)));
      }).pipe(Effect.provide(RuntimeContext.phantom));

    // Invitations need mail, and the dashboard's address for their links.
    const InvitationsLive: Layer.Layer<never, never, Access | ControlDatabase> =
      Option.isSome(auth.mailer) && Option.isSome(web)
        ? Invitations.layer.pipe(
            Layer.provide(
              InvitationRepositoryD1.layer({
                invite: ({ organizationId, email, role }) =>
                  asCaller((headers) =>
                    auth.api.createInvitation({
                      headers,
                      body: { organizationId, email, role },
                    }),
                  ).pipe(
                    // One pending for the address already: made by
                    // someone else since the use case read what it replaces.
                    Effect.mapError((error) =>
                      error.body?.code ===
                      "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION"
                        ? new InvitationRepositoryD1.AlreadyInvited()
                        : error.body?.code === "INVALID_EMAIL"
                          ? new InvitationRepositoryD1.AddressRefused()
                          : error,
                    ),
                  ),
                cancel: (invitationId) =>
                  asCaller((headers) =>
                    auth.api.cancelInvitation({
                      headers,
                      body: { invitationId },
                    }),
                  ),
                accept: (invitationId) =>
                  asCaller((headers) =>
                    auth.api.acceptInvitation({
                      headers,
                      body: { invitationId },
                    }),
                  ),
                reject: (invitationId) =>
                  asCaller((headers) =>
                    auth.api.rejectInvitation({
                      headers,
                      body: { invitationId },
                    }),
                  ),
              }),
            ),
            Layer.provide(
              InvitationMails.layer(web.value).pipe(
                Layer.provide([
                  InvitationMailRepositoryD1.layer,
                  Layer.succeed(Mailer, auth.mailer.value),
                ]),
              ),
            ),
          )
        : Layer.empty;

    const Tenancy = Layer.mergeAll(
      Workspaces.layer,
      Environments.layer,
      ApiKeys.layer,
      SavedViews.layer,
      InvitationsLive,
      ClientLimitsD1.layer,
    ).pipe(
      Layer.provideMerge(Access.layer),
      Layer.provide(
        Layer.mergeAll(
          EnvironmentRepositoryD1.layer,
          ApiKeyRepositoryD1.layer,
          SavedViewRepositoryD1.layer,
          WorkspaceRepositoryLive,
        ),
      ),
      Layer.provide(Layer.succeed(ControlDatabase, db)),
      Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
    );

    // A workspace's plan and size, and the ledger, built once per isolate.
    const { plans, sizes, reads } = yield* Effect.all({
      plans: Plans,
      sizes: WorkspaceSizes,
      reads: UsageReads,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Plans.layer(catalog).pipe(
            Layer.provide(WorkspacePlanRepositoryD1.layer),
          ),
          WorkspaceSizesD1.layer,
          UsageReads.layer.pipe(
            Layer.provide(LedgerRepositoryD1.layer),
            Layer.provide(Layer.succeed(UsageDatabase, usage)),
          ),
        ).pipe(Layer.provide(Layer.succeed(ControlDatabase, db))),
      ),
    );
    const limits = PlanLimits.make({ enabled: billing, plans, sizes });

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
                message: "Ingest address not configured.",
              }),
            ),
          onSome: (origin) =>
            Effect.succeed(new Addresses({ ingest: origin, api: own })),
        }),
      ),
    );

    // Read by the dashboard before anyone signs in, so it is outside
    // `Authentication`.
    const signInMethods = new SignInMethods({
      mail: auth.mail,
      passkeys: auth.passkeys,
    });
    const signInGroup = HttpApiBuilder.group(Api, "signIn", (handlers) =>
      handlers.handle("methods", () => Effect.succeed(signInMethods)),
    );

    const workspaces = HttpApiBuilder.group(Api, "workspaces", (handlers) =>
      Effect.gen(function* () {
        const use = yield* Workspaces;
        const access = yield* Access;
        return (
          handlers
            .handle("list", () =>
              Effect.flatMap(caller, use.list).pipe(unavailable),
            )
            // Asked here for a typed refusal; the sign-in system asks again
            // as it makes the organization, for its own route (`Auth.ts`).
            .handle("create", ({ payload }) =>
              Effect.gen(function* () {
                const principal = yield* caller;
                if (limits.enabled) {
                  const person = yield* access.asPerson(principal);
                  yield* limits.workspace(person.userId);
                }
                return yield* use.create(principal, payload);
              }).pipe(unavailable),
            )
            .handle("members", ({ params }) =>
              Effect.flatMap(caller, (principal) =>
                use.members(principal, params.workspaceId),
              ).pipe(unavailable),
            )
        );
      }),
    );

    const invitations = HttpApiBuilder.group(Api, "invitations", (handlers) =>
      Effect.gen(function* () {
        const on = yield* Effect.serviceOption(Invitations);
        const clientLimits = yield* ClientLimits;
        const access = yield* Access;
        /** Runs `f` on the use cases, or answers that there are none. */
        const use = <A, E>(
          f: (
            use: Invitations["Service"],
            principal: typeof CurrentPrincipal.Service,
          ) => Effect.Effect<A, E>,
        ) =>
          unavailable(
            Option.match(on, {
              onNone: (): Effect.Effect<A, E | MailOff, CurrentPrincipal> =>
                Effect.fail(noInvitations),
              onSome: (invitations) =>
                Effect.flatMap(caller, (principal) =>
                  f(invitations, principal),
                ),
            }),
          );
        /**
         * One more invitation mailed from this client address, unless it
         * sent its ten this minute. An address not said is not counted.
         */
        const perClient = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const address = clientAddress(request.headers["cf-connecting-ip"]);
          if (Option.isNone(address) || Option.isNone(on)) {
            return;
          }
          const taken = yield* clientLimits.take(
            `invite:${address.value}`,
            yield* DateTime.now,
            { window: Duration.minutes(1), max: invitesPerMinute },
          );
          if (!taken) {
            return yield* new TooManyRequests({
              message: "Too many invitations from here. Try again in a minute.",
            });
          }
        }).pipe(unavailable);
        return (
          handlers
            // With billing, a workspace whose members and pending
            // invitations make what its plan includes is refused, once the
            // caller is one who may invite, and before anything is reserved.
            .handle("invite", ({ params, payload }) =>
              Effect.andThen(
                perClient,
                use((invitations, principal) =>
                  Effect.gen(function* () {
                    if (limits.enabled) {
                      yield* access.toManageInvitations(
                        principal,
                        params.workspaceId,
                      );
                      yield* limits.invitation(
                        params.workspaceId,
                        payload.email,
                      );
                    }
                    return yield* invitations.invite(
                      principal,
                      params.workspaceId,
                      payload,
                    );
                  }),
                ),
              ),
            )
            .handle("pending", ({ params }) =>
              use((invitations, principal) =>
                invitations.pending(principal, params.workspaceId),
              ),
            )
            .handle("sendAgain", ({ params }) =>
              Effect.andThen(
                perClient,
                use((invitations, principal) =>
                  invitations.sendAgain(
                    principal,
                    params.workspaceId,
                    params.invitationId,
                  ),
                ),
              ),
            )
            .handle("revoke", ({ params }) =>
              use((invitations, principal) =>
                invitations.revoke(
                  principal,
                  params.workspaceId,
                  params.invitationId,
                ),
              ),
            )
            .handle("read", ({ params }) =>
              use((invitations, principal) =>
                invitations.read(principal, params.invitationId),
              ),
            )
            // With billing, a workspace that filled since the invitation was
            // made is not taken past its plan: read as the person invited is
            // shown it, so anyone else learns nothing.
            .handle("accept", ({ params }) =>
              use((invitations, principal) =>
                Effect.gen(function* () {
                  if (limits.enabled) {
                    const invitation = yield* invitations.read(
                      principal,
                      params.invitationId,
                    );
                    if (invitation.state === "pending") {
                      yield* limits.acceptance(invitation.workspace.id);
                    }
                  }
                  return yield* invitations.accept(
                    principal,
                    params.invitationId,
                  );
                }),
              ),
            )
            .handle("decline", ({ params }) =>
              use((invitations, principal) =>
                invitations.decline(principal, params.invitationId),
              ),
            )
        );
      }),
    );

    const environments = HttpApiBuilder.group(Api, "environments", (handlers) =>
      Effect.gen(function* () {
        const use = yield* Environments;
        const access = yield* Access;
        return (
          handlers
            .handle("list", ({ params }) =>
              Effect.flatMap(caller, (principal) =>
                use.list(principal, params.workspaceId),
              ).pipe(unavailable),
            )
            // A member's local environment (`local`) is never counted.
            .handle("create", ({ params, payload }) =>
              Effect.gen(function* () {
                const principal = yield* caller;
                if (limits.enabled) {
                  yield* access.toWorkspace(principal, params.workspaceId);
                  yield* limits.environment(params.workspaceId);
                }
                return yield* use.create(principal, {
                  workspaceId: params.workspaceId,
                  name: payload.name,
                });
              }).pipe(unavailable),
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
            )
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

    // A person's own saved views, in the control database: `Access` says
    // whose (`toOwnViews`), so a key is refused and sign-in off is `local`.
    const savedViews = HttpApiBuilder.group(Api, "savedViews", (handlers) =>
      Effect.gen(function* () {
        const use = yield* SavedViews;
        return handlers
          .handle("list", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.list(principal, params.environmentId),
            ).pipe(unavailable),
          )
          .handle("create", ({ params, payload }) =>
            Effect.flatMap(caller, (principal) =>
              use.create(principal, params.environmentId, payload),
            ).pipe(unavailable),
          )
          .handle("update", ({ params, payload }) =>
            Effect.flatMap(caller, (principal) =>
              use.update(
                principal,
                params.environmentId,
                params.viewId,
                payload,
              ),
            ).pipe(unavailable),
          )
          .handle("remove", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              use.remove(principal, params.environmentId, params.viewId),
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
            // The paths to read and the search are checked after access,
            // so a stranger learns nothing, and with a message: a Schema's
            // refusal of the query would be an empty 400
            // (`RequestFields.ts`, `RequestSearch.ts`).
            .handle("list", ({ params, query: { q, ...query } }) =>
              onEnvironment(params, (object) =>
                Effect.all([
                  Effect.fromResult(RequestFields.read(query.fields)),
                  Effect.fromResult(RequestSearch.read(q)),
                ]).pipe(
                  Effect.flatMap(([fields, search]) =>
                    object.listRequests({
                      ...query,
                      fields,
                      search,
                      limit: query.limit ?? defaultPageSize,
                    }),
                  ),
                  Effect.flatMap(pageOf),
                ),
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
            // request's is (`CheckAgain.ts`). Who asked is kept for the
            // request's timeline, labelled as a secret's setter is.
            .handle("verify", ({ params }) =>
              Effect.flatMap(caller, (who) =>
                onEnvironment(params, (object) =>
                  object
                    .verifyRequest(params.requestId, setBy(who))
                    .pipe(Effect.flatMap(checkOf)),
                ),
              ),
            )
            .handle("verifyHeld", ({ params, payload }) =>
              Effect.flatMap(caller, (who) =>
                onEnvironment(params, (object) =>
                  object
                    .verifyRequests(payload, setBy(who))
                    .pipe(Effect.flatMap(checksOf)),
                ),
              ),
            )
            .handle("replay", ({ params, payload }) =>
              Effect.flatMap(caller, (who) =>
                onEnvironment(params, (object) =>
                  object.replayRequest(
                    params.requestId,
                    payload.destination ?? null,
                    setBy(who),
                  ),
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
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.replayDelivery(params.deliveryId, setBy(who)),
              ),
            ),
          )
          .handle("cancel", ({ params }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.cancelDelivery(params.deliveryId, setBy(who)),
              ),
            ),
          )
          .handle("replayMatching", ({ params, payload }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.replayDeliveries(payload, setBy(who)),
              ),
            ),
          );
      }),
    );

    // Issues: read, and acknowledged or resolved by hand by whoever may
    // reach the environment, an API key included, as a replay is. Who
    // acted is kept, labelled as a secret's setter is.
    const issues = HttpApiBuilder.group(Api, "issues", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("list", ({ params, query }) =>
            onEnvironment(params, (object) =>
              object.listIssues({
                ...query,
                limit: query.limit ?? defaultPageSize,
              }),
            ),
          )
          .handle("get", ({ params }) =>
            onEnvironment(params, (object) => object.getIssue(params.issueId)),
          )
          .handle("acknowledge", ({ params }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.acknowledgeIssue(params.issueId, setBy(who)),
              ),
            ),
          )
          .handle("resolve", ({ params }) =>
            Effect.flatMap(caller, (who) =>
              onEnvironment(params, (object) =>
                object.resolveIssue(params.issueId, setBy(who)),
              ),
            ),
          );
      }),
    );

    // A request's timeline, its verdicts' checks typed (`Timeline.ts`),
    // and one attempt whole.
    const timeline = HttpApiBuilder.group(Api, "timeline", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("request", ({ params }) =>
            onEnvironment(params, (object) =>
              object
                .requestTimeline(params.requestId)
                .pipe(Effect.flatMap(timelineOf)),
            ),
          )
          .handle("attempt", ({ params }) =>
            onEnvironment(params, (object) =>
              object.attempt(params.deliveryId, params.attemptId),
            ),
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
        const directory = yield* Environments;
        // A source's `verify` the registry refuses is refused once the
        // caller may reach the environment, naming the source, before the
        // object is asked; the object checks too. So is a destination's
        // URL this deployment does not send to, naming the destination;
        // that only here, since only this Worker applies routing and the
        // object is not given the setting. The dispatcher refuses such a
        // URL again at send, for routing stored before the rule.
        const checked = (definition: RoutingDefinition) =>
          Option.match(
            Option.orElse(refusedVerify(definition), () =>
              destinations === "public"
                ? DestinationAddress.refusedDestination(definition)
                : Option.none(),
            ),
            {
              onSome: Effect.fail,
              onNone: () => Effect.void,
            },
          );
        // A connection's names and URL are read once the caller may reach
        // the environment (`Connections.read`), and its URL held to the
        // same rule as at apply, unless a machine sends to it.
        const connection = (payload: ConnectPayload) =>
          Effect.flatMap(
            Effect.fromResult(Connections.read(payload)),
            (read) =>
              destinations === "public" &&
              read.via !== "listen" &&
              read.url !== undefined
                ? Option.match(DestinationAddress.refusal(read.url), {
                    onSome: (found) =>
                      Effect.fail(
                        new InvalidDestination({
                          destination: read.destination,
                          field: "url",
                          message: found.message,
                        }),
                      ),
                    onNone: () => Effect.succeed(read),
                  })
                : Effect.succeed(read),
          );
        return (
          handlers
            .handle("get", ({ params }) =>
              onEnvironment(params, (object) => object.getRouting()),
            )
            // Routing is plan-blind: a destination given more retries than
            // the workspace's plan allows is refused here, after access, as
            // a `verify` the registry refuses is. A connection gives no
            // retries, so connecting asks nothing of the plan.
            .handle("apply", ({ params, query, payload }) =>
              onEnvironment(params, (object) =>
                Effect.gen(function* () {
                  yield* checked(payload);
                  if (limits.enabled) {
                    const environment = yield* directory.get(
                      yield* caller,
                      params.environmentId,
                    );
                    yield* limits.routing(environment.workspaceId, payload);
                  }
                  return yield* object.applyRouting(
                    payload,
                    query.force === "true",
                  );
                }),
              ),
            )
            // Whoever may apply routing may connect, an API key included.
            // Who asked is kept on the change, labelled as a secret's setter
            // is.
            .handle("connect", ({ params, payload }) =>
              Effect.flatMap(caller, (who) =>
                onEnvironment(params, (object) =>
                  Effect.flatMap(connection(payload), (read) =>
                    object.connectDestination({ ...read, by: setBy(who) }),
                  ),
                ),
              ),
            )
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

    // Mail is offered where the deployment sends it and there are members
    // to send it to.
    const mailOffered: MailOffered = !signIn
      ? "sign-in-off"
      : Option.isNone(auth.mailer)
        ? "mail-off"
        : "yes";
    const alertsView = (settings: AlertSettings) =>
      new AlertsView({
        mail: settings.mail,
        mailOffered,
        webhook: settings.webhook,
      });

    /**
     * A webhook address as this deployment takes one: an address at all
     * (`WebhookUrl.read`, which the object checks again), and a public one
     * unless a local stack says `any`, as a destination's URL is. The
     * refusal never quotes the address.
     */
    const checkWebhook = (
      url: Redacted.Redacted<string>,
    ): Effect.Effect<Redacted.Redacted<string>, WebhookUrl.InvalidWebhookUrl> =>
      Result.match(WebhookUrl.read(url), {
        onFailure: (refused) => Effect.fail(refused),
        onSuccess: (read) =>
          destinations === "public" &&
          Option.isSome(DestinationAddress.refusal(Redacted.value(read.url)))
            ? Effect.fail(
                new WebhookUrl.InvalidWebhookUrl({
                  reason:
                    "Webhook URL must be public. Local and private addresses are refused.",
                }),
              )
            : Effect.succeed(read.url),
      });

    // Who is told of an environment's issues. Whoever may reach the
    // environment may say, an API key included, as with its secrets. The
    // webhook's address is never answered.
    const alerts = HttpApiBuilder.group(Api, "alerts", (handlers) =>
      Effect.gen(function* () {
        const onEnvironment = yield* reach;
        return handlers
          .handle("get", ({ params }) =>
            onEnvironment(params, (object) =>
              Effect.map(object.alertSettings(), alertsView),
            ),
          )
          .handle("set", ({ params, payload }) =>
            Effect.gen(function* () {
              const who = yield* caller;
              if (payload.mail === true && mailOffered !== "yes") {
                return yield* new MailNotOffered({
                  message:
                    mailOffered === "sign-in-off"
                      ? "Sign-in is off, so there are no members to mail."
                      : "This deployment sends no mail.",
                });
              }
              const url =
                payload.webhookUrl === undefined || payload.webhookUrl === null
                  ? payload.webhookUrl
                  : yield* checkWebhook(payload.webhookUrl);
              return yield* onEnvironment(params, (object) =>
                Effect.gen(function* () {
                  if (url === null) {
                    yield* object.removeAlertWebhook();
                  } else if (url !== undefined) {
                    yield* object.setAlertWebhook({ url, setBy: setBy(who) });
                  }
                  if (payload.mail !== undefined) {
                    yield* object.setMailAlerts(payload.mail);
                  }
                  return alertsView(yield* object.alertSettings());
                }),
              );
            }),
          )
          .handle("test", ({ params }) =>
            onEnvironment(params, (object) =>
              Effect.map(object.testAlert(), (channels) => ({ channels })),
            ),
          );
      }),
    );

    // What a workspace used in its period, for its members and its keys.
    const subscriptions = Subscriptions.make(db);
    const config = billing ? yield* Polar.settings : undefined;
    const provider = config ? Polar.make(config) : undefined;
    const signing = config
      ? yield* Config.Redacted("DURABLEHOOKS_POLAR_WEBHOOK_SECRET")
      : undefined;
    const billingQueue = yield* Cloudflare.Queues.WriteQueue(BillingQueue);
    const wake = (id: string) =>
      billingQueue.send(id).pipe(
        Effect.provide(RuntimeContext.phantom),
        Effect.catch(() => Effect.logError("Billing wake-up failed")),
      );
    const webhook = PolarWebhook.route(
      signing,
      config?.organization,
      (receipt, id, now) =>
        subscriptions
          .receive(receipt, id, now)
          .pipe(Effect.flatMap((fresh) => (fresh ? wake(id) : Effect.void))),
    );
    const payments = Payments.make(
      subscriptions,
      provider,
      Option.getOrUndefined(web),
    );
    const usageGroup = HttpApiBuilder.group(Api, "usage", (handlers) =>
      Effect.gen(function* () {
        const read = WorkspaceUsage.make({
          enabled: billing,
          subscriptions,
          catalog,
          payments: provider !== undefined,
          access: yield* Access,
          reads,
          environments: yield* Environments,
        });
        return handlers
          .handle("checkout", ({ params, payload }) =>
            Effect.flatMap(caller, (p) =>
              payments.checkout(params.workspaceId, p, payload.plan),
            ).pipe(unavailable),
          )
          .handle("portal", ({ params }) =>
            Effect.flatMap(caller, (p) =>
              payments.portal(params.workspaceId, p),
            ).pipe(unavailable),
          )
          .handle("change", ({ params, payload }) =>
            Effect.flatMap(caller, (p) =>
              payments.change(params.workspaceId, p, payload.plan),
            ).pipe(
              Effect.tap(() => wake(params.workspaceId)),
              unavailable,
            ),
          )
          .handle("workspace", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              read(principal, params.workspaceId),
            ).pipe(unavailable),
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
        webhook,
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
          alerts,
          session,
          signInGroup,
          addresses,
          workspaces,
          invitations,
          environments,
          keys,
          savedViews,
          requests,
          deliveries,
          issues,
          timeline,
          activity,
          routing,
          usageGroup,
        ]),
        Layer.provide(AuthenticationLive),
        Layer.provide(Tenancy),
        Layer.provide(Layer.succeed(Notices, notices)),
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(
    Effect.provide(Auth.layer.pipe(Layer.provideMerge(QueuedNotices.layer))),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.SecretsStore.ReadSecretBinding),
    Effect.provide(Cloudflare.Queues.WriteQueueBinding),
    Effect.provide(Cloudflare.Email.SendBinding),
  ),
);
