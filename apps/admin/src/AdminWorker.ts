/**
 * The admin Worker: the control plane for whoever runs the hosted service,
 * on an origin of its own.
 *
 * It is kept apart from everything tenants reach. Its API (`AdminApi`) is
 * served here and nowhere else: the public API Worker does not have it, and
 * the web Worker's forwarder cannot reach it. It binds the control database
 * itself, for the operator log and the control plane's use cases
 * (`SignUpAllowlist`, `People`, `TenantDirectory`, `Find`), and the
 * environment objects, to ask one for its counts, deliveries, routing (for
 * its destinations' hosts), sources (how each verifies, whether it has a
 * secret, its verdicts) and listener. What
 * those answer is narrowed to what an operator may see (`OperatorView.ts`)
 * before it leaves here: never a webhook's body or headers. Through the same
 * binding it suspends, resumes and purges an environment's object, as
 * `TenantDirectory`'s `EnvironmentStore`.
 *
 * It binds the Usage database too, the ledger (docs/usage.md): to answer
 * what environments counted (`UsageReads`: every tenant at once, workspaces
 * ranked or listed, one workspace, one environment), named from the
 * directory where it still has them (`TenantDirectory.lookUp`) and copied
 * into the admin contract by `UsageView.ts`, and to keep a deleted
 * environment's usage.
 * Before a delete removes the directory's row, the environment's workspace
 * is stored in the ledger (`Ledger.attribute`); the object's purge answers
 * the hours the ledger had not confirmed, as final reports, and they are
 * recorded here (`Ledger.record`) before the purge counts as done. So a
 * delete succeeds only once its usage is in the ledger, and a delete run
 * again purges again, gets the same reports from the object's marker and
 * records them again, which changes nothing. The tenancy context knows
 * none of this: its `EnvironmentStore` port is the same, and the joining
 * is here.
 *
 * - **Who may.** An operator is a person whose account's address is on
 *   the operators' list (`Operators`): the `DURABLEHOOKS_OPERATORS` secret
 *   in the account's Secrets Store, bound here read-only
 *   (`OperatorListSecret`). The caller is resolved on every request by
 *   asking the API Worker, over its service binding, for the session the
 *   request's `Cookie` header carries, and nothing else of the request: an
 *   `Authorization` header is never passed on, so a bearer session token
 *   (what `dh login` keeps) does not work here. The list is asked each
 *   time, and read from the secret at most every 30 seconds, so an address
 *   taken off it in Cloudflare loses access within that, with no deploy.
 *   A list that cannot be read lets nobody in: the request is answered
 *   503.
 * - **Signing in.** Operators sign in with their ordinary account, here, so
 *   the session cookie is this origin's alone, with their password or, on
 *   a deployment that offers them, a passkey they added in the dashboard.
 *   A few of the sign-in system's endpoints are passed on to the API Worker
 *   under this Worker's own address, as the web Worker passes requests on
 *   (`SignIn.ts`); a sign-in for an address not on the list is answered as
 *   a wrong password and never passed on. A passkey names no address
 *   until it has signed in, so its answer is read here first: an account
 *   that is not an operator's has the session just made ended, gets no
 *   cookie, and is answered as a passkey that could not be verified. Each
 *   operator's sign-in is in the operator log, by the way they came in,
 *   written before the cookie is handed over. Whether a passkey is offered
 *   the sign-in screen reads with no credential (`/v1/operator-sign-in`),
 *   from the API Worker's own answer (`/v1/sign-in`), so the rule is kept
 *   in one place.
 * - **The operator audit.** Each action in the operator log, and each
 *   sign-in, is told to whoever runs the service once it has ended
 *   (docs/notices.md): the log's listener (`OperatorNotices.ts`) puts a
 *   notice on the notices queue, which this Worker binds. A notice never
 *   fails or holds up the action.
 * - **Other sites.** A request that can change something must carry this
 *   Worker's own origin (`SameOrigin.ts`).
 * - **Mail.** On a deployment that sends mail (`DURABLEHOOKS_MAIL_FROM`),
 *   this Worker binds the sender as the API Worker does
 *   (`AccountMailer`), and is given the dashboard's origin by the stack
 *   (`DashboardOrigin.ts`): letting an address sign up mails it a link to
 *   the dashboard's sign-up, and an operator can have that mail sent again
 *   (`SignUpAllowlist`, `InvitationMails`). With no mail neither is bound
 *   and nothing is sent.
 * - **Open sign-up.** Whether the deployment opened sign-up to anyone
 *   (`DURABLEHOOKS_SIGNUP_OPEN`, read as the API Worker reads it) is shown
 *   on the Sign-up screen, and is changed only by a deploy.
 * - **Sign-in off.** With `DURABLEHOOKS_AUTH=false` there are no accounts,
 *   so there are no operators, and every request is refused.
 * - **The canary.** If the deployment has one (`DURABLEHOOKS_CANARY_URL`
 *   and `DURABLEHOOKS_CANARY_TOKEN`), operators are shown its report:
 *   this Worker asks the canary each time, with its token and nothing of
 *   the operator's request, and passes on what it says
 *   (`@durablehooks/api/CanaryClient`, which the notifier reads it with
 *   too). The browser never reaches the canary. Reads are not logged; a
 *   run, which asks the canary to send, is (`CanaryRun.ts`).
 * - **The secrets key.** Operators are shown the versions the environment
 *   Worker runs with, by fingerprint, and re-encrypt every environment's
 *   secrets under the sealing one, a page of the directory per request
 *   (`SecretsKeyRotation`, through `EnvironmentStore`'s `secretsKeys` and
 *   `resealSecrets` on the objects). Only versions, fingerprints, counts
 *   and identifiers cross, copied into the admin contract by
 *   `SecretsKeyView.ts`; each page is in the operator log.
 * - **Slack.** On a deployment with the Slack app's token
 *   (`DURABLEHOOKS_SLACK_BOT_TOKEN`), operators are shown which workspace
 *   and bot it is and the channels it can see, asked of Slack each time
 *   (`SlackWorkspaceApi`), and choose the channels notices are posted to.
 *   New destinations are checked against Slack. The choice is written to the
 *   control database (`notice_channels`) inside the operator log
 *   (`SlackSettingsView.ts`); the notifier reads it from there. This Worker
 *   never posts: the token is here only to list, and goes nowhere but
 *   Slack's `Authorization` header.
 * - **Its app.** The control plane's single-page app, built from
 *   `apps/web/src/admin` into `apps/web/dist-admin`, is this Worker's static
 *   assets, served before it runs: `/assets/admin.js` and
 *   `/assets/admin.css`. The public web Worker serves another directory, so
 *   none of it can be downloaded from the public origin. Every other `GET`
 *   that is not the API or sign-in is answered with the app's one document
 *   (`AdminShell.ts`), so a reload at any address works.
 *
 * Any other path, under `/v1`, `/api/auth` or `/assets`, answers 404.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  AdminApi,
  OperatorWorkspaceUsageDetail,
  CurrentOperator,
  defaultDeliveryPageSize,
  defaultDirectoryPageSize,
  defaultLogPageSize,
  defaultUsageWindow,
  defaultWindow,
  defaultUsageRanking,
  EnvironmentUsageNotFound,
  OperatorAuthentication,
  OperatorEnvironment,
  OperatorSignInMethods,
  OperatorSlackSettings,
  SlackChannelRefused,
  SlackChannelsChanged,
  SlackNotSet,
  SlackUnreachable,
  overviewDeadLetters,
  overviewStorage,
  overviewWorkspaces,
  SignUpMailing,
  WorkspaceUsageNotFound,
} from "@durablehooks/api/AdminApi";
import {
  ServiceUnavailable,
  SignInMethods,
  Unauthorized,
} from "@durablehooks/api/Api";
import { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import * as ChannelChoicesD1 from "@durablehooks/d1/ChannelChoicesD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as TransientFailure from "@durablehooks/d1/TransientFailure";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as InvitationMailRepositoryD1 from "@durablehooks/d1/InvitationMailRepositoryD1";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import * as OwnersD1 from "@durablehooks/d1/OwnersD1";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as UsageDatabaseResource from "@durablehooks/d1/UsageDatabaseResource";
import * as OperatorLogRepositoryD1 from "@durablehooks/d1/OperatorLogRepositoryD1";
import * as PeopleRepositoryD1 from "@durablehooks/d1/PeopleRepositoryD1";
import * as SavedViewRepositoryD1 from "@durablehooks/d1/SavedViewRepositoryD1";
import * as SignUpAllowlistRepositoryD1 from "@durablehooks/d1/SignUpAllowlistRepositoryD1";
import * as WorkspaceDirectoryRepositoryD1 from "@durablehooks/d1/WorkspaceDirectoryRepositoryD1";
import * as AccountMailer from "@durablehooks/email/AccountMailer";
import * as QueuedNotices from "@durablehooks/notices-queue/QueuedNotices";
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import { SlackWorkspace } from "@durablehooks/notices/application/SlackWorkspace";
import {
  ChannelChoice,
  check as checkChoice,
  stopDeploysOnly,
  refusalWords,
} from "@durablehooks/notices/domain/SlackChannels";
import * as SlackSettings from "@durablehooks/slack/SlackSettings";
import * as SlackWorkspaceApi from "@durablehooks/slack/SlackWorkspaceApi";
import * as CachedOperatorList from "@durablehooks/secrets-store/CachedOperatorList";
import * as OperatorListSecret from "@durablehooks/secrets-store/OperatorListSecret";
import { Environment } from "@durablehooks/environment/Environment";
import type { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Find } from "@durablehooks/tenancy/application/Find";
import { InvitationMails } from "@durablehooks/tenancy/application/InvitationMails";
import { Mailer } from "@durablehooks/tenancy/application/Mailer";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import {
  EnvironmentStore,
  EnvironmentStoreGone,
  EnvironmentStoreUnavailable,
} from "@durablehooks/tenancy/application/EnvironmentStore";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Operators } from "@durablehooks/tenancy/application/Operators";
import { People } from "@durablehooks/tenancy/application/People";
import { SecretsKeyRotation } from "@durablehooks/tenancy/application/SecretsKeyRotation";
import { SignUpAllowlist } from "@durablehooks/tenancy/application/SignUpAllowlist";
import {
  EnvironmentNotFound,
  type EnvironmentRecord,
  TenantDirectory,
} from "@durablehooks/tenancy/application/TenantDirectory";
import type { NotAskedReason } from "@durablehooks/tenancy/domain/KeyRotation";
import type { Operator } from "@durablehooks/tenancy/domain/Operator";
import {
  SignupAllowlist,
  SignupPolicy,
} from "@durablehooks/tenancy/domain/SignupPolicy";
import * as SignUpOpen from "@durablehooks/tenancy/domain/SignUpOpen";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { durableObjectStorageLimitBytes } from "@durablehooks/usage/domain/EnvironmentStorage";
import type { Meter } from "@durablehooks/usage/domain/Meter";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import * as UsageWindow from "@durablehooks/usage/domain/UsageWindow";
import { BillingConflict } from "@durablehooks/api/Billing";
import * as Subscription from "@durablehooks/billing/domain/Subscription";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import * as BillingLedger from "@durablehooks/d1/BillingLedgerD1";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import { BillingQueue } from "@durablehooks/environment/BillingQueueResource";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { RuntimeContext, Stage } from "alchemy";
import {
  Config,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import {
  Cookies,
  Etag,
  FetchHttpClient,
  Headers,
  HttpClientRequest,
  HttpClientResponse,
  HttpPlatform,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import * as AdminShell from "./AdminShell.ts";
import * as Canary from "@durablehooks/api/CanaryClient";
import * as CanaryRun from "./CanaryRun.ts";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as OperatorNotices from "./OperatorNotices.ts";
import * as DashboardOrigin from "./DashboardOrigin.ts";
import * as OperatorView from "./OperatorView.ts";
import * as SameOrigin from "./SameOrigin.ts";
import * as SecretsKeyView from "./SecretsKeyView.ts";
import * as SlackSettingsView from "./SlackSettingsView.ts";
import * as SignIn from "./SignIn.ts";
import * as ProductAnalytics from "./ProductAnalytics.ts";
import * as Growth from "./Growth.ts";
import * as UsageView from "./UsageView.ts";

/**
 * The port this Worker is served on locally: 4403, unless
 * `DURABLEHOOKS_DEV_ADMIN_PORT` says otherwise.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_ADMIN_PORT").pipe(
  Config.withDefault(4403),
);

/**
 * The custom domain this Worker is served on: `admin.<domain>`, under the
 * domain `DURABLEHOOKS_DOMAIN` names. Unset, the Worker has only its
 * `workers.dev` address and Alchemy leaves custom domains alone.
 */
const domain = Config.String("DURABLEHOOKS_DOMAIN").pipe(
  Config.map((apex) => `admin.${apex}`),
  Config.withDefault(undefined),
);

/**
 * The name this Worker is deployed under: `admin` on `prod`, as the other
 * Workers are `www`, `api` and `in` there, and Alchemy's own on every other
 * stage. Read as an optional service, since a Worker's props cannot ask
 * for the stage. Changing the name replaces the Worker.
 */
const named = Effect.serviceOption(Stage).pipe(
  Effect.map((stage) =>
    Option.contains(stage, "prod") ? { name: "admin" } : {},
  ),
);

/** Whether the stack has accounts at all. On unless explicitly turned off. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
);

/**
 * The deployment's sign-up list, decoded as the API Worker decodes it
 * (`SignupAllowlist`): shown beside the addresses operators added, and
 * never changed from here.
 */
const signUpList = Config.schema(
  SignupAllowlist,
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
).pipe(Config.withDefault(SignupPolicy.closed));

/** What the Overview ranks workspaces by: what they received, and what failed. */
const received: Meter = "requests";
const failed: Meter = "failed";

/** The ways a store (the control database, an object) can fail. */
type StoreFailure = PersistenceError | EnvironmentClient.EnvironmentUnreachable;

const isStoreFailure = (error: unknown): error is StoreFailure =>
  Predicate.isTagged(error, "PersistenceError") ||
  Predicate.isTagged(error, "EnvironmentUnreachable");

/**
 * Whether asking again, a moment later, could get a store's answer: the
 * rule the API Worker keeps too. An object that could not be reached, the
 * control database unavailable after its own retries
 * (`TransientFailure.isUnavailable`), or the operators' list that could not
 * be read (`CachedOperatorList.isUnreadable`), which is read again on the
 * next question. An object unreachable behind `EnvironmentStore` arrives as
 * the `PersistenceError` it is wrapped in (`store`, below), and counts the
 * same. Anything else will fail the same way again: our bug, not the
 * caller's to retry.
 */
const mayAskAgain = (error: StoreFailure): boolean =>
  error._tag === "EnvironmentUnreachable" ||
  Predicate.isTagged(error.cause, "EnvironmentUnreachable") ||
  TransientFailure.isUnavailable(error) ||
  CachedOperatorList.isUnreadable(error);

/**
 * Reports a store that could not answer for now as `ServiceUnavailable`
 * (a 503 with `Retry-After`), makes any other store failure a defect (a
 * 500), and leaves every other error as it is.
 */
const storesUnavailable = <A, E, R>(
  call: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, StoreFailure> | ServiceUnavailable, R> =>
  Effect.catch(
    call,
    (
      error,
    ): Effect.Effect<never, Exclude<E, StoreFailure> | ServiceUnavailable> => {
      if (!isStoreFailure(error)) {
        return Effect.fail(error as Exclude<E, StoreFailure>);
      }
      return mayAskAgain(error)
        ? Effect.logError("a store was unavailable", error).pipe(
            Effect.andThen(
              Effect.fail(
                new ServiceUnavailable({
                  message: "The service could not be reached. Try again.",
                }),
              ),
            ),
          )
        : Effect.logError("a store failed", error).pipe(
            Effect.andThen(Effect.die(error)),
          );
    },
  );

/** Runs a use case as the operator the request comes from. */
const asOperator = <A, E, R>(
  useCase: (operator: Operator) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    return yield* useCase(yield* CurrentOperator);
  }).pipe(storesUnavailable);

const decodeSession = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignIn.Session),
);
const decodeSignedIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignIn.SignedIn),
);
const decodePasskeySignedIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignIn.PasskeySignedIn),
);
const decodeSignInMethods = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(SignInMethods)),
);

/** A refusal in the shape the API gives the same error. */
const refusal = <S extends Schema.Top>(
  schema: S,
  error: S["Type"],
  status: number,
) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(error).pipe(
    Effect.orDie,
    Effect.flatMap((body) =>
      HttpServerResponse.json(body, {
        status,
        headers: { "cache-control": "no-store" },
      }),
    ),
    Effect.orDie,
  );

const signInOff = new Forbidden({
  message:
    "This stack runs with sign-in off, so it has no accounts and no operators. The control plane needs sign-in on.",
});

const crossSite = new Forbidden({
  message:
    "A request that changes something must come from the control plane's own origin.",
});

const unreachable = new ServiceUnavailable({
  message: "Sign-in could not be reached. Try again.",
});

/** Every 503 this Worker answers says when to try again. */
const RetryAfter = HttpRouter.middleware(
  (app) =>
    Effect.map(app, (response) =>
      response.status === 503 && response.headers["retry-after"] === undefined
        ? HttpServerResponse.setHeader(response, "retry-after", "1")
        : response,
    ),
  { global: true },
);

export default class AdminWorker extends Cloudflare.Worker<AdminWorker>()(
  "Admin",
  Effect.map(Effect.all([named, ErrorTail.props]), ([named, tail]) => ({
    main: import.meta.url,
    // Its traces go to the notifier, which tells of the errors in them.
    ...tail,
    dev: { port: devPort },
    ...named,
    domain,
    // The control plane's built script and stylesheet, from the workspace
    // root, and only those: never the web Worker's `apps/web/dist`.
    // `alchemy.run.ts` builds them before this Worker is planned. A path
    // that names no file falls through to `fetch` below.
    assets: { directory: "apps/web/dist-admin" },
  })),
  Effect.gen(function* () {
    const api = yield* Cloudflare.Workers.Fetch(ApiWorker);
    const objects = yield* Environment.from(EnvironmentHost);
    const signIn = yield* signInRequired;
    const excluded = (yield* Config.String("DURABLEHOOKS_GROWTH_EXCLUDE").pipe(
      Config.withDefault(""),
    ))
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    // Built here, once per isolate, so the list read from the secret is
    // kept between requests.
    const operators = yield* Effect.gen(function* () {
      return yield* Operators;
    }).pipe(
      Effect.provide(
        Operators.layer.pipe(
          Layer.provide(
            Layer.succeed(OperatorList, yield* OperatorListSecret.bind),
          ),
        ),
      ),
    );
    const db = yield* ControlDatabaseResource.bind;
    // Read here, where Alchemy binds them.
    const canary = yield* Effect.gen(function* () {
      return yield* Canary.Canary;
    }).pipe(
      Effect.provide(
        Canary.Canary.layer(yield* Canary.settings).pipe(
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
    );
    const usage = yield* UsageDatabaseResource.bind;
    const audience = Effect.gen(function* () {
      // Acme runs in a different account. Resolve its current target on each read.
      const { report } = yield* canary.report;
      return {
        operators: yield* operators.addresses,
        excluded:
          report === null
            ? excluded
            : [...excluded, report.target.environmentId],
      };
    });
    if (signIn) yield* ProductAnalytics.install(db, usage, audience);
    const billing = yield* BillingSettings.enabled;
    const catalog = yield* BillingSettings.catalog;
    const subscriptions = Subscriptions.make(db);
    const billingLedger = BillingLedger.make(usage);
    const billingQueue = yield* Cloudflare.Queues.WriteQueue(BillingQueue);
    // The Slack app's token, read here, where Alchemy binds it: only to ask
    // Slack which channels the app can see. None is no Slack.
    const slackWorkspace = yield* Option.match(yield* SlackSettings.settings, {
      onNone: () => Effect.succeedNone,
      onSome: (settings) =>
        Effect.gen(function* () {
          return Option.some(yield* SlackWorkspace);
        }).pipe(
          Effect.provide(
            SlackWorkspaceApi.layer(settings).pipe(
              Layer.provide(FetchHttpClient.layer),
            ),
          ),
        ),
    });
    // The channels chosen, read and written as they are now: no cache here.
    const channelChoices = yield* Effect.gen(function* () {
      return yield* ChannelChoices;
    }).pipe(
      Effect.provide(
        ChannelChoicesD1.layer.pipe(
          Layer.provide(Layer.succeed(ControlDatabase, db)),
        ),
      ),
    );

    // The ledger and its reads, and the directory's rows, built here once
    // per isolate. The ledger asks the directory for a workspace only for
    // an environment it does not know one for.
    const { ledger, usageReads, environmentRows } = yield* Effect.gen(
      function* () {
        return {
          ledger: yield* Ledger,
          usageReads: yield* UsageReads,
          environmentRows: yield* EnvironmentRepository,
        };
      },
    ).pipe(
      Effect.provide(
        Layer.mergeAll(Ledger.layer, UsageReads.layer).pipe(
          Layer.provide(LedgerRepositoryD1.layer),
          Layer.provide(OwnersD1.layerFor(signIn)),
          Layer.provide(Layer.succeed(UsageDatabase, usage)),
          Layer.provideMerge(EnvironmentRepositoryD1.layer),
          Layer.provide(Layer.succeed(ControlDatabase, db)),
        ),
      ),
    );
    // This Worker's own address, which Alchemy binds into it, as `Auth.ts`
    // reads the API Worker's. While the stack is planned there is none.
    const bound = yield* (yield* Cloudflare.Worker.URL).pipe(
      Effect.provide(RuntimeContext.phantom),
    );
    const self =
      typeof bound === "string" && bound !== ""
        ? Option.some(SameOrigin.toOrigin(bound))
        : Option.none<string>();

    /**
     * The environment objects, as the directory's `EnvironmentStore`. An
     * object that cannot be reached is a store that could not answer. One
     * that says it is gone while its record exists breaks the order a
     * delete keeps (the record goes before the object is purged): a defect.
     */
    const store = (operation: string) =>
      Effect.mapError(
        (error: EnvironmentClient.EnvironmentUnreachable | PersistenceError) =>
          error._tag === "PersistenceError"
            ? error
            : new PersistenceError({
                operation: `EnvironmentStore.${operation}`,
                cause: error,
              }),
      );
    const goneWithARecord = <A, E, R>(
      call: Effect.Effect<A, E | EnvironmentGone, R>,
    ): Effect.Effect<A, Exclude<E, EnvironmentGone>, R> =>
      call.pipe(
        Effect.catchIf(
          (error): error is EnvironmentGone =>
            Predicate.isTagged(error, "EnvironmentGone"),
          (error) => Effect.die(error),
        ),
      ) as Effect.Effect<A, Exclude<E, EnvironmentGone>, R>;
    /**
     * An object asked about the secrets key, its failures as the store's:
     * gone is gone; anything else is why it could not be asked, which the
     * walk reports and logs here by its tag alone, never the call's
     * arguments or answer.
     */
    const askedAboutKeys = <A, E extends { readonly _tag: string }>(
      environmentId: EnvironmentId,
      call: Effect.Effect<A, E>,
    ) =>
      call.pipe(
        Effect.catch(
          (
            error,
          ): Effect.Effect<
            never,
            EnvironmentStoreGone | EnvironmentStoreUnavailable
          > => {
            if (error._tag === "EnvironmentGone") {
              return Effect.fail(new EnvironmentStoreGone({ environmentId }));
            }
            const reason: NotAskedReason =
              error._tag === "EnvironmentUnreachable"
                ? "unreachable"
                : error._tag === "SecretsKeyUnavailable"
                  ? "key-unavailable"
                  : "storage";
            return Effect.logWarning(
              `an environment could not be asked about the secrets key: ${error._tag}`,
            ).pipe(
              Effect.annotateLogs("durablehooks.environment.id", environmentId),
              Effect.andThen(
                Effect.fail(
                  new EnvironmentStoreUnavailable({ environmentId, reason }),
                ),
              ),
            );
          },
        ),
      );
    const EnvironmentStoreLive = Layer.succeed(
      EnvironmentStore,
      EnvironmentStore.of({
        suspend: (id) =>
          EnvironmentClient.make(objects, id)
            .pause()
            .pipe(
              goneWithARecord,
              store("suspend"),
              Effect.provide(RuntimeContext.phantom),
            ),
        resume: (id) =>
          EnvironmentClient.make(objects, id)
            .resume()
            .pipe(
              goneWithARecord,
              store("resume"),
              Effect.provide(RuntimeContext.phantom),
            ),
        purge: (id) =>
          EnvironmentClient.make(objects, id).purge().pipe(
            store("purge"),
            // The environment's last usage, as final reports: recorded
            // before the purge counts as done. Nobody is told it is
            // settled: the object is gone, and its marker keeps them.
            Effect.flatMap(ledger.record),
            Effect.asVoid,
            Effect.provide(RuntimeContext.phantom),
          ),
        secretsKeys: (id) =>
          askedAboutKeys(
            id,
            EnvironmentClient.make(objects, id)
              .secretsKeys()
              .pipe(Effect.provide(RuntimeContext.phantom)),
          ),
        resealSecrets: (id) =>
          askedAboutKeys(
            id,
            EnvironmentClient.make(objects, id)
              .resealSecrets()
              .pipe(Effect.provide(RuntimeContext.phantom)),
          ),
      }),
    );

    // Mail to an address an operator lets sign up, if the deployment sends
    // mail and the stack said where the dashboard is: bound here, where
    // Alchemy binds what a Worker's outer Effect reads.
    const mailer = yield* AccountMailer.bind;
    // Whether sign-up is open to anyone: only shown here. The API Worker
    // decides, and refuses it without mail (`OpenSignUp.ts` there).
    const signUpOpen = yield* SignUpOpen.config;
    const dashboard = yield* DashboardOrigin.dashboardOrigin;
    const InvitationMailsLive: Layer.Layer<never, never, ControlDatabase> =
      Option.isSome(mailer) && Option.isSome(dashboard)
        ? InvitationMails.layer(dashboard.value).pipe(
            Layer.provide([
              InvitationMailRepositoryD1.layer,
              Layer.succeed(Mailer, mailer.value),
            ]),
          )
        : Layer.empty;

    // The control plane's use cases, all writing to the one operator log,
    // which tells the notices queue what each action came to.
    const { operatorLog, signUpAllowlist, people, directory, find, rotation } =
      yield* Effect.gen(function* () {
        return {
          operatorLog: yield* OperatorLog,
          signUpAllowlist: yield* SignUpAllowlist,
          people: yield* People,
          directory: yield* TenantDirectory,
          find: yield* Find,
          rotation: yield* SecretsKeyRotation,
        };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            SignUpAllowlist.layer(yield* signUpList),
            People.layer,
            TenantDirectory.layer,
            Find.layer,
            SecretsKeyRotation.layer,
          ).pipe(
            Layer.provideMerge(OperatorLog.layer),
            Layer.provide(OperatorNotices.layer),
            Layer.provide(QueuedNotices.layer),
            Layer.provide(Layer.succeed(Operators, operators)),
            Layer.provide(
              Layer.mergeAll(
                InvitationMailsLive,
                EnvironmentStoreLive,
                OperatorLogRepositoryD1.layer,
                SignUpAllowlistRepositoryD1.layer,
                PeopleRepositoryD1.layer,
                WorkspaceDirectoryRepositoryD1.layer,
                EnvironmentRepositoryD1.layer,
                ApiKeyRepositoryD1.layer,
                SavedViewRepositoryD1.layer,
              ),
            ),
            Layer.provide(Layer.succeed(ControlDatabase, db)),
            Layer.provide(SecureRandom.layerWebCrypto),
          ),
        ),
      );

    /**
     * Sends a request on to the API Worker, under this Worker's own
     * address, which a service binding ignores for routing. Only `headers`
     * go with it.
     */
    const upstream = (
      method: "GET" | "POST",
      pathAndQuery: string,
      headers: Record<string, string>,
      body?: Uint8Array,
    ) =>
      Effect.gen(function* () {
        const origin = yield* Option.match(self, {
          onNone: () => Effect.fail(unreachable),
          onSome: Effect.succeed,
        });
        const request = HttpClientRequest.make(method)(
          `${origin}${pathAndQuery}`,
        ).pipe(HttpClientRequest.setHeaders(headers));
        return yield* api(
          body === undefined
            ? request
            : HttpClientRequest.bodyUint8Array(
                request,
                body,
                headers["content-type"] ?? "application/json",
              ),
        );
      });

    /** A response from the API Worker, as this Worker's own. */
    const relay = (
      response: HttpClientResponse.HttpClientResponse,
      body: Uint8Array,
    ) =>
      // Cookies are carried apart from the other headers, so that two
      // `Set-Cookie` headers are not joined into one.
      HttpServerResponse.uint8Array(body, {
        status: response.status,
        headers: Headers.remove(
          Headers.remove(response.headers, "set-cookie"),
          "content-length",
        ),
        cookies: response.cookies,
      });

    /** The request's headers to pass on: never its `Authorization`. */
    const passedOn = (request: HttpServerRequest.HttpServerRequest) =>
      Object.fromEntries(
        Object.entries(request.headers).filter(
          ([name]) => name.toLowerCase() !== "authorization",
        ),
      );

    /**
     * The operator a request comes from, from its session cookie alone.
     * Signed out is `Unauthorized`; signed in as anyone else `Forbidden`.
     */
    const caller = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const cookie = request.headers["cookie"];
      if (cookie === undefined || cookie === "") {
        return yield* new Unauthorized({ message: "Sign in." });
      }
      const response = yield* upstream("GET", SignIn.sessionPath, {
        cookie,
      }).pipe(
        Effect.tapError((error) =>
          Effect.logError("the session could not be read", error),
        ),
        Effect.mapError(() => unreachable),
      );
      if (response.status !== 200) {
        yield* Effect.logError(
          `the session could not be read: ${response.status}`,
        );
        return yield* unreachable;
      }
      const text = yield* response.text.pipe(
        Effect.mapError(() => unreachable),
      );
      const session = decodeSession(text);
      if (Option.isNone(session)) {
        return yield* unreachable;
      }
      if (session.value === null) {
        return yield* new Unauthorized({ message: "Sign in." });
      }
      const operator = yield* operators
        .recognise({
          userId: UserId.make(session.value.user.id),
          email: session.value.user.email,
        })
        .pipe(
          Effect.tapError((error) =>
            Effect.logError("the operators' list could not be read", error),
          ),
          Effect.mapError(() => unreachable),
        );
      if (Option.isNone(operator)) {
        return yield* new Forbidden({
          message: "This account is not an operator.",
        });
      }
      return operator.value;
    }).pipe(Effect.provide(RuntimeContext.phantom));

    const AuthenticationLive = Layer.succeed(
      OperatorAuthentication,
      (handler) =>
        Effect.flatMap(caller, (who) =>
          Effect.provideService(handler, CurrentOperator, who),
        ),
    );

    const operator = HttpApiBuilder.group(AdminApi, "operator", (handlers) =>
      handlers
        .handle("whoami", () =>
          Effect.gen(function* () {
            return yield* CurrentOperator;
          }),
        )
        .handle("list", () =>
          asOperator((operator) => people.operators(operator)),
        ),
    );

    const log = HttpApiBuilder.group(AdminApi, "log", (handlers) =>
      handlers.handle("list", ({ query }) =>
        operatorLog
          .list({
            limit: query.limit ?? defaultLogPageSize,
            before: query.before,
            operator: query.operator,
            action: query.action,
            outcome: query.outcome,
            // The query's own check makes these both given or neither.
            target:
              query.targetKind === undefined || query.targetId === undefined
                ? undefined
                : { kind: query.targetKind, id: query.targetId },
          })
          .pipe(storesUnavailable),
      ),
    );

    const signUp = HttpApiBuilder.group(AdminApi, "signUp", (handlers) =>
      handlers
        .handle("mailing", () =>
          asOperator(() =>
            Effect.succeed(
              new SignUpMailing({
                mail: Option.isSome(mailer) && Option.isSome(dashboard),
                open: signUpOpen,
              }),
            ),
          ),
        )
        .handle("list", () =>
          asOperator((operator) => signUpAllowlist.list(operator)),
        )
        .handle("allow", ({ payload }) =>
          asOperator((operator) => signUpAllowlist.allow(operator, payload)),
        )
        .handle("disallow", ({ payload }) =>
          asOperator((operator) => signUpAllowlist.disallow(operator, payload)),
        )
        .handle("inviteAgain", ({ payload }) =>
          asOperator((operator) =>
            signUpAllowlist.inviteAgain(operator, payload),
          ),
        ),
    );

    const peopleGroup = HttpApiBuilder.group(AdminApi, "people", (handlers) =>
      handlers
        .handle("list", ({ query }) =>
          asOperator((operator) =>
            people.list(operator, {
              limit: query.limit ?? defaultDirectoryPageSize,
              before: query.before,
              email: query.email,
            }),
          ),
        )
        .handle("get", ({ params }) =>
          asOperator((operator) => people.get(operator, params.userId)),
        )
        .handle("endSessions", ({ params, payload }) =>
          asOperator((operator) =>
            people.endSessions(operator, {
              userId: params.userId,
              reason: payload.reason,
            }),
          ),
        )
        .handle("disable", ({ params, payload }) =>
          asOperator((operator) =>
            people.disable(operator, {
              userId: params.userId,
              reason: payload.reason,
            }),
          ),
        )
        .handle("enable", ({ params, payload }) =>
          asOperator((operator) =>
            people.enable(operator, {
              userId: params.userId,
              reason: payload.reason,
            }),
          ),
        ),
    );

    /**
     * One environment as an operator sees it: its record, and from its
     * object whether it is suspended, its counts and listener, narrowed by
     * `OperatorView`. An object that says it is gone
     * was deleted since its record was read.
     */
    const operatorView = (
      record: EnvironmentRecord,
      window: typeof defaultWindow | undefined = undefined,
    ) =>
      Effect.gen(function* () {
        const object = EnvironmentClient.make(objects, record.environment.id);
        const suspendedAt = yield* object.pausedSince();
        const activity = yield* object.activity(window ?? defaultWindow);
        // Only to turn the counts' destination names into hosts.
        const routing = yield* object.getRouting();
        const presence = yield* object.presence();
        return new OperatorEnvironment({
          suspended: Option.isSome(suspendedAt),
          suspendedAt: Option.getOrNull(suspendedAt),
          record,
          activity: OperatorView.activity(
            activity,
            routing.definition.destinations,
          ),
          presence: OperatorView.presence(presence),
        });
      }).pipe(
        Effect.catchTag("EnvironmentGone", () =>
          Effect.fail(
            new EnvironmentNotFound({
              environmentId: record.environment.id,
            }),
          ),
        ),
      );

    const directoryGroup = HttpApiBuilder.group(
      AdminApi,
      "directory",
      (handlers) =>
        handlers
          .handle("find", ({ query }) =>
            asOperator((operator) => find.find(operator, query.q)),
          )
          .handle("workspaces", ({ query }) =>
            asOperator((operator) =>
              directory.listWorkspaces(operator, {
                limit: query.limit ?? defaultDirectoryPageSize,
                before: query.before,
                name: query.name,
              }),
            ),
          )
          .handle("workspace", ({ params }) =>
            asOperator((operator) =>
              directory.getWorkspace(operator, params.workspaceId),
            ),
          )
          .handle("environment", ({ params, query }) =>
            asOperator((operator) =>
              Effect.gen(function* () {
                // The directory first: an environment it does not have is
                // a 404, and its object is never woken.
                const record = yield* directory.getEnvironment(
                  operator,
                  params.environmentId,
                );
                return yield* operatorView(record, query.window);
              }),
            ),
          )
          .handle("environmentDeliveries", ({ params, query }) =>
            asOperator((operator) =>
              Effect.gen(function* () {
                // The directory first, as for the environment itself.
                const record = yield* directory.getEnvironment(
                  operator,
                  params.environmentId,
                );
                const page = yield* EnvironmentClient.make(
                  objects,
                  record.environment.id,
                ).listDeliveries({
                  limit: query.limit ?? defaultDeliveryPageSize,
                  before: query.before,
                  status: query.status,
                });
                return OperatorView.deliveryPage(page);
              }).pipe(
                Effect.catchTag("EnvironmentGone", () =>
                  Effect.fail(
                    new EnvironmentNotFound({
                      environmentId: params.environmentId,
                    }),
                  ),
                ),
              ),
            ),
          )
          .handle("environmentSources", ({ params }) =>
            asOperator((operator) =>
              Effect.gen(function* () {
                // The directory first, as for the environment itself. Read
                // apart from it, so the screen draws without this.
                const record = yield* directory.getEnvironment(
                  operator,
                  params.environmentId,
                );
                const overview = yield* EnvironmentClient.make(
                  objects,
                  record.environment.id,
                ).sources();
                return OperatorView.sources(overview);
              }).pipe(
                Effect.catchTag("EnvironmentGone", () =>
                  Effect.fail(
                    new EnvironmentNotFound({
                      environmentId: params.environmentId,
                    }),
                  ),
                ),
              ),
            ),
          )
          .handle("suspendEnvironment", ({ params, payload }) =>
            asOperator((operator) =>
              directory
                .suspendEnvironment(operator, {
                  environmentId: params.environmentId,
                  reason: payload.reason,
                })
                .pipe(Effect.flatMap((record) => operatorView(record))),
            ),
          )
          .handle("resumeEnvironment", ({ params, payload }) =>
            asOperator((operator) =>
              directory
                .resumeEnvironment(operator, {
                  environmentId: params.environmentId,
                  reason: payload.reason,
                })
                .pipe(Effect.flatMap((record) => operatorView(record))),
            ),
          )
          .handle("deleteEnvironment", ({ params, payload }) =>
            asOperator((operator) =>
              Effect.gen(function* () {
                // Its workspace goes into the ledger before the directory's
                // row goes, so its usage keeps an owner. Run again once the
                // row is gone, there is nothing to read: the first run
                // stored it.
                const row = yield* environmentRows.findById(
                  params.environmentId,
                );
                if (Option.isSome(row) && row.value.slug === payload.slug) {
                  yield* ledger.attribute(
                    params.environmentId,
                    row.value.workspaceId,
                  );
                }
                yield* directory.deleteEnvironment(operator, {
                  environmentId: params.environmentId,
                  slug: payload.slug,
                  reason: payload.reason,
                });
              }),
            ),
          )
          .handle("revokeKey", ({ params, payload }) =>
            asOperator((operator) =>
              directory.revokeKey(operator, {
                keyId: params.keyId,
                reason: payload.reason,
              }),
            ),
          ),
    );

    /**
     * How operators may sign in, for the screen shown before anyone has:
     * the API Worker's own answer of whether passkeys are offered, asked
     * each time. Nothing of the request goes with it.
     */
    const operatorSignIn = HttpApiBuilder.group(
      AdminApi,
      "operatorSignIn",
      (handlers) =>
        handlers.handle("methods", () =>
          Effect.gen(function* () {
            const response = yield* upstream("GET", "/v1/sign-in", {});
            const text = yield* response.text;
            const methods =
              response.status === 200
                ? decodeSignInMethods(text)
                : Option.none<SignInMethods>();
            if (Option.isNone(methods)) {
              return yield* Effect.fail(
                `the sign-in methods could not be read: ${response.status}`,
              );
            }
            return new OperatorSignInMethods({
              passkeys: methods.value.passkeys,
            });
          }).pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.tapError((error) =>
              Effect.logError("how to sign in could not be read", error),
            ),
            Effect.mapError(() => unreachable),
          ),
        ),
    );

    // Reads of the canary are never in the operator log, as no read is. A
    // run is, written before the canary is asked, with what was asked for;
    // with no reason, as nothing is asked before one (`CanaryRun.ts`).
    const canaryGroup = HttpApiBuilder.group(AdminApi, "canary", (handlers) =>
      handlers
        .handle("report", () => canary.report)
        .handle("events", ({ query }) => canary.events(query))
        .handle("event", ({ params }) => canary.event(params.eventId))
        .handle("run", ({ payload }) =>
          asOperator((operator) =>
            canary.run(payload.scenarios, (run) =>
              operatorLog.record(
                {
                  operator,
                  action: CanaryRun.runAction,
                  target: CanaryRun.runTarget(payload.scenarios),
                },
                run,
              ),
            ),
          ),
        ),
    );

    // The secrets key: what the service runs with (a read, not logged), and
    // a page of the walk (logged by the use case, a page a row).
    const secretsKeyGroup = HttpApiBuilder.group(
      AdminApi,
      "secretsKey",
      (handlers) =>
        handlers
          .handle("keys", () =>
            asOperator((operator) =>
              Effect.map(rotation.keysInUse(operator), SecretsKeyView.keys),
            ),
          )
          .handle("reseal", ({ payload }) =>
            asOperator((operator) =>
              Effect.map(
                rotation.reseal(operator, {
                  after: payload.after,
                  reason: payload.reason,
                }),
                SecretsKeyView.page,
              ),
            ),
          ),
    );

    // The same conflict can be detected on read or during the guarded write.
    const staleChoice = () =>
      new SlackChannelsChanged({
        message:
          "Slack channels changed while you were editing. Review the latest channels and choose again.",
      });
    const settingsGroup = HttpApiBuilder.group(
      AdminApi,
      "settings",
      (handlers) =>
        handlers
          .handle("slack", () =>
            asOperator(() =>
              Effect.gen(function* () {
                const chosen = Option.getOrNull(
                  Option.map(
                    yield* channelChoices.read,
                    SlackSettingsView.choice,
                  ),
                );
                if (Option.isNone(slackWorkspace)) {
                  return new OperatorSlackSettings({
                    app: { _tag: "NotSet" },
                    channels: { _tag: "NotAsked" },
                    choice: chosen,
                  });
                }
                const [identity, listing] = yield* Effect.all(
                  [
                    Effect.result(slackWorkspace.value.identity),
                    Effect.result(slackWorkspace.value.channels),
                  ],
                  { concurrency: 2 },
                );
                return new OperatorSlackSettings({
                  app: Result.isSuccess(identity)
                    ? SlackSettingsView.connected(identity.success)
                    : {
                        _tag: "Failed",
                        problem: SlackSettingsView.problemOf(identity.failure),
                      },
                  channels: Result.isSuccess(listing)
                    ? SlackSettingsView.listed(listing.success)
                    : {
                        _tag: "Failed",
                        problem: SlackSettingsView.problemOf(listing.failure),
                      },
                  choice: chosen,
                });
              }),
            ),
          )
          .handle("chooseSlack", ({ payload }) =>
            asOperator((operator) =>
              Effect.gen(function* () {
                if (Option.isNone(slackWorkspace)) {
                  return yield* new SlackNotSet({
                    message:
                      "This deployment has no Slack app's token. Run the bootstrap with DURABLEHOOKS_SLACK_BOT_TOKEN, then deploy.",
                  });
                }
                // Compare against the saved revision before trusting retained
                // destinations. The atomic append below still guards racing saves.
                const current = Option.getOrNull(yield* channelChoices.readNow);
                if ((current?.revision ?? 0) !== payload.expectedRevision) {
                  return yield* staleChoice();
                }
                const checked =
                  stopDeploysOnly(current, payload) ??
                  checkChoice(
                    yield* slackWorkspace.value.channels.pipe(
                      Effect.mapError((error) => {
                        const problem = SlackSettingsView.problemOf(error);
                        return new SlackUnreachable({
                          problem,
                          message: SlackSettingsView.problemWords(problem),
                        });
                      }),
                    ),
                    payload,
                  );
                if (checked._tag === "Refused") {
                  return yield* new SlackChannelRefused({
                    refusals: checked.refusals,
                    message: checked.refusals.map(refusalWords).join(" "),
                  });
                }
                const chosen = new ChannelChoice({
                  revision: payload.expectedRevision + 1,
                  growth: checked.growth,
                  alerts: checked.alerts,
                  usage: checked.usage,
                  deploys: checked.deploys,
                  at: yield* DateTime.now,
                  by: operator.email,
                });
                yield* operatorLog.record(
                  {
                    operator,
                    action: SlackSettingsView.choiceAction,
                    target: SlackSettingsView.choiceTarget(chosen),
                    reason: payload.reason,
                  },
                  channelChoices
                    .choose(chosen)
                    .pipe(
                      Effect.flatMap((saved) =>
                        saved ? Effect.void : Effect.fail(staleChoice()),
                      ),
                    ),
                );
                return SlackSettingsView.choice(chosen);
              }),
            ),
          ),
    );

    /** The window a usage read covers, and its range now. */
    const usageRange = (window: UsageWindow.UsageWindow | undefined) =>
      Effect.map(DateTime.now, (now) => {
        const chosen = window ?? defaultUsageWindow;
        return { window: chosen, range: UsageWindow.rangeOf(chosen, now) };
      });

    /** The workspaces among usage rows, as the directory names them. */
    const workspaceIdsOf = (
      rows: ReadonlyArray<{ readonly workspaceId: string | null }>,
    ): ReadonlyArray<WorkspaceId> =>
      rows.flatMap((row) =>
        row.workspaceId === null ? [] : [WorkspaceId.make(row.workspaceId)],
      );

    /**
     * The usage reads: the ledger's numbers, named from the directory
     * where it still has them. None is logged. Each answers whole or not
     * at all: a part that cannot be read fails it, and a ledger that
     * cannot answer is a 503 (`storesUnavailable`), as the control
     * database is. The directory's own screens read nothing here, so they
     * answer while the ledger does not.
     */
    const usageGroup = HttpApiBuilder.group(AdminApi, "usage", (handlers) =>
      handlers
        .handle("grant", ({ params, payload }) =>
          asOperator((operator) =>
            Effect.gen(function* () {
              const id = params.workspaceId;
              const names = yield* directory.lookUp(operator, {
                workspaceIds: [id],
                environmentIds: [],
              });
              if (!billing || !names.workspaces.length)
                return yield* new WorkspaceUsageNotFound({ workspaceId: id });
              const before = yield* subscriptions.read(id);
              const now = DateTime.toEpochMillis(yield* DateTime.now);
              const grant =
                payload.plan === "free"
                  ? null
                  : {
                      plan: payload.plan,
                      until: now + payload.days * 86400000,
                    };
              const reason = payload.reason.trim();
              if (!reason)
                return yield* new BillingConflict({
                  message: "Give a reason for this change.",
                });
              yield* operatorLog.record(
                {
                  operator,
                  action: ActionName.make(
                    grant ? "workspace.grant" : "workspace.revoke-grant",
                  ),
                  target: {
                    kind: "workspace",
                    id,
                    label:
                      before.plan +
                      " to " +
                      payload.plan +
                      (grant
                        ? " until " +
                          DateTime.formatIso(DateTime.makeUnsafe(grant.until))
                        : ""),
                  },
                  reason,
                },
                Effect.gen(function* () {
                  const d = before.details;
                  if (
                    d.subscription ||
                    d.checkoutUntil > now ||
                    (!grant && !d.grant)
                  )
                    return yield* new BillingConflict({
                      message: "Only a complimentary plan can be changed here.",
                    });
                  if (
                    !(yield* subscriptions.save(before, { ...d, grant }, now))
                  )
                    return yield* new BillingConflict({
                      message: "Billing changed. Refresh the workspace.",
                    });
                }),
              );
              yield* billingQueue.send(id).pipe(
                Effect.provide(RuntimeContext.phantom),
                Effect.catch(() => Effect.logError("Billing wake-up failed")),
              );
              return { updated: true };
            }),
          ),
        )
        .handle("growth", () =>
          asOperator(() =>
            Effect.gen(function* () {
              const group = yield* audience;
              return yield* Growth.read(
                db,
                usage,
                group.operators,
                group.excluded,
              );
            }),
          ),
        )
        .handle("overview", ({ query }) =>
          asOperator((operator) =>
            Effect.gen(function* () {
              const { window, range } = yield* usageRange(query.window);
              const read = yield* Effect.all(
                {
                  previousTotals: usageReads.totals(
                    UsageScope.all,
                    range.previous,
                  ),
                  series: usageReads.series(UsageScope.all, range),
                  active: usageReads.active(UsageScope.all, range),
                  busiest: usageReads.workspaces(range, {
                    _tag: "Ranked",
                    meter: received,
                    limit: overviewWorkspaces,
                  }),
                  failing: usageReads.workspaces(range, {
                    _tag: "Ranked",
                    meter: failed,
                    limit: overviewWorkspaces,
                  }),
                  largestStorage: usageReads.largestStorage(overviewStorage),
                  deadLetters: usageReads.deadLetters(overviewDeadLetters),
                  directory: directory.sizes(operator, { since: range.from }),
                  people: people.count(operator, { since: range.from }),
                },
                { concurrency: "unbounded" },
              );
              const names = yield* directory.lookUp(operator, {
                workspaceIds: workspaceIdsOf([
                  ...read.busiest,
                  ...read.failing,
                  ...read.largestStorage,
                ]),
                environmentIds: read.largestStorage.map(
                  (entry) => entry.environmentId,
                ),
              });
              return UsageView.overview({
                ...read,
                window,
                range,
                storageLimitBytes: durableObjectStorageLimitBytes,
                names: UsageView.namesOf(names),
              });
            }),
          ),
        )
        .handle("workspaces", ({ query }) =>
          asOperator((operator) =>
            Effect.gen(function* () {
              const { window, range } = yield* usageRange(query.window);
              // The query's check lets exactly one of the two through.
              const rows = yield* usageReads.workspaces(
                range,
                query.rank === undefined
                  ? { _tag: "Listed", workspaceIds: query.ids ?? [] }
                  : {
                      _tag: "Ranked",
                      meter: query.rank,
                      limit: query.limit ?? defaultUsageRanking,
                    },
              );
              const names = yield* directory.lookUp(operator, {
                workspaceIds: workspaceIdsOf(rows),
                environmentIds: [],
              });
              return UsageView.workspaces({
                window,
                range,
                workspaces: rows,
                names: UsageView.namesOf(names),
              });
            }),
          ),
        )
        .handle("workspace", ({ params, query }) =>
          asOperator((operator) =>
            Effect.gen(function* () {
              const { window, range } = yield* usageRange(query.window);
              const scope = UsageScope.workspace(params.workspaceId);
              const read = yield* Effect.all(
                {
                  previousTotals: usageReads.totals(scope, range.previous),
                  series: usageReads.series(scope, range),
                  environments: usageReads.environments(range, {
                    _tag: "InWorkspace",
                    workspaceId: params.workspaceId,
                  }),
                },
                { concurrency: "unbounded" },
              );
              const names = yield* directory.lookUp(operator, {
                workspaceIds: [params.workspaceId],
                environmentIds: read.environments.map(
                  (entry) => entry.environmentId,
                ),
              });
              // The ledger holds a workspace only through its
              // environments; one it has none for and the directory has
              // not got either is unknown.
              if (
                read.environments.length === 0 &&
                names.workspaces.length === 0
              ) {
                return yield* new WorkspaceUsageNotFound({
                  workspaceId: params.workspaceId,
                });
              }
              const detail = UsageView.workspaceDetail({
                ...read,
                workspaceId: params.workspaceId,
                window,
                range,
                names: UsageView.namesOf(names),
              });
              if (!billing || !names.workspaces.length) return detail;
              const account = yield* subscriptions.read(params.workspaceId);
              const d = account.details;
              const now = DateTime.toEpochMillis(yield* DateTime.now);
              const plan = Subscription.effective(d, catalog, now);
              const totals = yield* billingLedger.usage(
                params.workspaceId,
                Subscription.period(d, now),
              );
              return new OperatorWorkspaceUsageDetail({
                ...detail,
                billing: {
                  name: plan.name,
                  source: d.subscription
                    ? ("subscription" as const)
                    : d.grant
                      ? ("grant" as const)
                      : ("free" as const),
                  status: d.subscription?.cancel
                    ? "canceling"
                    : (d.subscription?.status ??
                      (d.checkoutUntil > now ? "pending" : "active")),
                  until: d.subscription
                    ? DateTime.makeUnsafe(d.subscription.end)
                    : d.grant
                      ? DateTime.makeUnsafe(d.grant.until)
                      : null,
                  graceUntil: d.grace
                    ? DateTime.makeUnsafe(d.grace.until)
                    : null,
                  checked: account.checked
                    ? DateTime.makeUnsafe(account.checked)
                    : null,
                  pending: !!account.pending,
                  used: totals.billable,
                  allowance: plan.allowance,
                },
              });
            }),
          ),
        )
        .handle("environment", ({ params, query }) =>
          Effect.gen(function* () {
            const { window, range } = yield* usageRange(query.window);
            const found = yield* usageReads.environment(
              params.environmentId,
              range,
            );
            if (Option.isNone(found)) {
              return yield* new EnvironmentUsageNotFound({
                environmentId: params.environmentId,
              });
            }
            const scope = UsageScope.environment(params.environmentId);
            const { series, previousTotals } = yield* Effect.all(
              {
                series: usageReads.series(scope, range),
                previousTotals: usageReads.totals(scope, range.previous),
              },
              { concurrency: "unbounded" },
            );
            return UsageView.environment({
              window,
              range,
              usage: found.value,
              previousTotals,
              series,
            });
          }).pipe(storesUnavailable),
        ),
    );

    /** Signs an operator in, and records it; anyone else is turned away. */
    const signInRoute = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = new Uint8Array(yield* request.arrayBuffer);
      const email = SignIn.emailOf(new TextDecoder().decode(body));
      if (Option.isNone(email) || !(yield* operators.isOperator(email.value))) {
        return yield* HttpServerResponse.json(SignIn.wrongPassword.body, {
          status: SignIn.wrongPassword.status,
        });
      }
      const { response, answer } = yield* operatorLog.signIn(
        email.value,
        Effect.gen(function* () {
          const response = yield* upstream(
            "POST",
            new URL(request.url, "http://admin").pathname,
            passedOn(request),
            body,
          );
          const answer = new Uint8Array(yield* response.arrayBuffer);
          return { response, answer };
        }),
        ({ response, answer }) =>
          response.status === 200
            ? Option.map(
                decodeSignedIn(new TextDecoder().decode(answer)),
                (signedIn) => UserId.make(signedIn.user.id),
              )
            : Option.none(),
      );
      return relay(response, answer);
    });

    /**
     * Ends the session a passkey sign-in just made, as signing out would:
     * by the cookie the API Worker set for it, which never reaches the
     * browser.
     */
    const endSession = (made: HttpClientResponse.HttpClientResponse) =>
      Effect.gen(function* () {
        const origin = yield* Option.match(self, {
          onNone: () => Effect.fail(unreachable),
          onSome: Effect.succeed,
        });
        const response = yield* upstream(
          "POST",
          `${SignIn.basePath}/sign-out`,
          {
            cookie: Cookies.toCookieHeader(made.cookies),
            origin,
            "content-type": "application/json",
          },
          new TextEncoder().encode("{}"),
        );
        if (response.status !== 200) {
          return yield* Effect.fail(
            `the session could not be ended: ${response.status}`,
          );
        }
      });

    /**
     * A passkey sign-in: its challenge's answer, passed on, and the answer
     * read before it goes back. An operator's is recorded and passed on;
     * anyone else's session is ended, and they are answered as a passkey
     * that could not be verified. On a deployment that offers no passkeys,
     * the API Worker does not have the path, nor does this one.
     */
    const passkeySignInRoute = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = new Uint8Array(yield* request.arrayBuffer);
      const response = yield* upstream(
        "POST",
        SignIn.passkeySignInPath,
        passedOn(request),
        body,
      );
      if (response.status === 404) {
        return HttpServerResponse.empty({ status: 404 });
      }
      if (response.status !== 200) {
        return relay(response, new Uint8Array(yield* response.arrayBuffer));
      }
      // From here a session exists: it reaches the browser only once the
      // sign-in is in the log, and is ended if anything stops that,
      // reading the answer included.
      return yield* Effect.gen(function* () {
        const answer = new Uint8Array(yield* response.arrayBuffer);
        const signedIn = decodePasskeySignedIn(
          new TextDecoder().decode(answer),
        );
        if (
          Option.isNone(signedIn) ||
          !(yield* operators.isOperator(signedIn.value.user.email))
        ) {
          yield* endSession(response);
          return yield* HttpServerResponse.json(SignIn.passkeyRefused.body, {
            status: SignIn.passkeyRefused.status,
          });
        }
        const userId = UserId.make(signedIn.value.user.id);
        yield* operatorLog.signIn(
          signedIn.value.user.email,
          Effect.succeed(userId),
          Option.some,
          "passkey",
        );
        return relay(response, answer);
      }).pipe(
        Effect.onError(() =>
          endSession(response).pipe(
            Effect.catch((error) =>
              Effect.logError("a passkey's session could not be ended", error),
            ),
          ),
        ),
      );
    });

    /**
     * Asking for a passkey's challenge, passed on as it is, or answered as
     * any unknown path where the API Worker has none.
     */
    const passkeyChallengeRoute = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const response = yield* upstream(
        "GET",
        SignIn.passkeyChallengePath,
        passedOn(request),
      );
      const answer = new Uint8Array(yield* response.arrayBuffer);
      return response.status === 404
        ? HttpServerResponse.empty({ status: 404 })
        : relay(response, answer);
    });

    /** Sign-out and reading the session, passed on as they are. */
    const passOn = (method: "GET" | "POST") =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://admin");
        const body =
          method === "POST"
            ? new Uint8Array(yield* request.arrayBuffer)
            : undefined;
        const response = yield* upstream(
          method,
          `${url.pathname}${url.search}`,
          passedOn(request),
          body,
        );
        return relay(response, new Uint8Array(yield* response.arrayBuffer));
      });

    /** A failure to reach the API Worker or the log is a 503. */
    const orUnavailable = <E, R>(
      handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) =>
      handler.pipe(
        Effect.catch((error) =>
          Effect.andThen(
            Effect.logError("a sign-in request could not be passed on", error),
            refusal(ServiceUnavailable, unreachable, 503),
          ),
        ),
      );

    const signInRoutes = Layer.mergeAll(
      HttpRouter.add(
        "POST",
        `${SignIn.basePath}/sign-in/email`,
        orUnavailable(signInRoute),
      ),
      HttpRouter.add(
        "POST",
        `${SignIn.basePath}/sign-out`,
        orUnavailable(passOn("POST")),
      ),
      HttpRouter.add("GET", SignIn.sessionPath, orUnavailable(passOn("GET"))),
      HttpRouter.add(
        "GET",
        SignIn.passkeyChallengePath,
        orUnavailable(passkeyChallengeRoute),
      ),
      HttpRouter.add(
        "POST",
        SignIn.passkeySignInPath,
        orUnavailable(passkeySignInRoute),
      ),
    );

    /**
     * The app's one document, for every `GET` no other route has. The API,
     * sign-in and the built files keep answering 404 for a path they do
     * not have, as any unknown path is answered.
     */
    const documentRoute = HttpRouter.add(
      "GET",
      "/*",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const reply = AdminShell.respond({
          method: request.method,
          path: new URL(request.url, "http://admin").pathname,
        });
        return reply === null
          ? HttpServerResponse.empty({ status: 404 })
          : reply.body === null
            ? HttpServerResponse.empty({
                status: reply.status,
                headers: reply.headers,
              })
            : HttpServerResponse.text(reply.body, {
                status: reply.status,
                headers: reply.headers,
                contentType: reply.headers["content-type"],
              });
      }),
    );

    /**
     * Before any route: with sign-in off every request is refused, and a
     * request that changes something must come from this origin.
     */
    const Guard = HttpRouter.middleware(
      (app) =>
        Effect.gen(function* () {
          if (!signIn) {
            return yield* refusal(Forbidden, signInOff, 403);
          }
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (
            !SameOrigin.allowed({
              method: request.method,
              origin: request.headers["origin"],
              self: Option.getOrUndefined(self),
            })
          ) {
            return yield* refusal(Forbidden, crossSite, 403);
          }
          return yield* app;
        }),
      { global: true },
    );

    return {
      fetch: Layer.mergeAll(
        HttpApiBuilder.layer(AdminApi),
        signInRoutes,
        documentRoute,
        Guard,
        RetryAfter,
      ).pipe(
        Layer.provide([
          operator,
          log,
          signUp,
          peopleGroup,
          directoryGroup,
          usageGroup,
          canaryGroup,
          secretsKeyGroup,
          settingsGroup,
          operatorSignIn,
        ]),
        Layer.provide(AuthenticationLive),
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.Workers.CronEventSourceLive),
    Effect.provide(Cloudflare.Workers.FetchBinding),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.SecretsStore.ReadSecretBinding),
    Effect.provide(Cloudflare.Queues.WriteQueueBinding),
    Effect.provide(Cloudflare.Email.SendBinding),
  ),
) {}
