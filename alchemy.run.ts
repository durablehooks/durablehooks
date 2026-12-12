/**
 * The whole of Durablehooks as one stack: every Worker, the Durable Object
 * they share, and the two D1 databases: the control database (the
 * directory, keys, the operator log, and the sign-in system's tables) and
 * the Usage database, the ledger of what every environment counted.
 *
 * `bun run dev` runs it on this machine, in local simulators. A deploy puts
 * the same stack on Cloudflare.
 *
 * The stylesheet and the dashboard's script are built here, before the
 * Worker that serves them is planned. This file runs however the stack is
 * started, so a stack never serves files older than their source, or none.
 *
 * Where one Worker is served is told to another here too: the API Worker is
 * given the web Worker's address, the admin Worker's and the ingest
 * Worker's, from the `url` Alchemy reports for each (`WebOrigin.ts`,
 * `AdminOrigin.ts`, `IngestOrigin.ts`). Clients ask the API where ingest
 * is; nobody else is told. On a deployment that sends mail the admin
 * Worker is given the web Worker's address too (`DashboardOrigin.ts`), for
 * the link in the mail an operator's sign-up invitation sends. The
 * notifier is given the admin Worker's, so a notice of what an operator
 * did links to the control plane (`apps/notifier/src/ControlPlane.ts`).
 *
 * Usage leaves each environment's object on a queue, as reports; the meter
 * Worker writes them to the ledger and tells each object what it holds
 * (docs/usage.md). It and the dispatcher consume queues and serve nothing.
 *
 * Notices for whoever runs the service (a sign-up, a new workspace, an
 * environment's first webhook, what an operator did) go on the notices
 * queue, which the API Worker, the admin Worker and the environment object
 * send to; the notifier Worker
 * takes them off and posts them to Slack (docs/notices.md), as a Slack
 * app, to the channels operators chose in the control plane. CI puts each
 * deploy's start and end there too, over Cloudflare's API; on `prod` the
 * queue has a fixed name for that (`NoticeQueueResource.ts`). The app's
 * bot token, `DURABLEHOOKS_SLACK_BOT_TOKEN`, read from the environment the
 * stack is deployed from (and, for the tests' stand-in alone,
 * `DURABLEHOOKS_SLACK_API_URL`), is given to the notifier, which posts
 * with it, and to the admin Worker, which lists the channels operators
 * choose from; no token is no Slack. On cron triggers of its
 * own it also checks the service and posts a daily digest: it binds the
 * ledger, the operators' list and the canary's two settings for that, as
 * the admin Worker does. It, too, serves nothing; its address is in the
 * outputs only because, under `alchemy dev` and the tests, the local
 * runtime runs a cron trigger by hand there.
 *
 * A tenant's alerts (an issue of one of their environments opened or was
 * resolved: docs/definition.md, "Alerts") leave each environment's object
 * on the alerts queue, never the notices queue; the alerter Worker takes
 * them off and sends them, by mail to the workspace's members (with the
 * same sender as account mail, `DURABLEHOOKS_MAIL_FROM`, when the
 * deployment has one) and to the webhook the tenant set, whose address it
 * asks the object for as it posts. It is given the web Worker's address
 * (`apps/alerter/src/WebOrigin.ts`), for the links in an alert. It serves
 * nothing.
 *
 * The notifier is also the Tail Worker of every other Worker: Cloudflare
 * hands it each of their invocations' traces, and it tells of the errors
 * in them. It is made first, and given to the others through `ErrorTail`
 * (`adapters/notices-queue`), which each Worker's props read; it is never
 * its own. It is given each Worker's script name, by what that Worker is
 * (`apps/notifier/src/WorkerNames.ts`), so an alert names the Worker.
 *
 * The admin Worker is the control plane, for whoever runs the hosted
 * service, on an origin of its own. It binds the API Worker for sign-in,
 * the control database for its log and its use cases, the ledger for what
 * environments counted, and the environment objects to read their counts,
 * and nothing tenants reach binds it. Who
 * its operators are is a secret, `DURABLEHOOKS_OPERATORS`, which it and the
 * API Worker (an operator's address may always sign up) bind read-only
 * and read while they run (`adapters/secrets-store`'s
 * `OperatorListSecret`). Deployed, the stack only looks it up in the
 * account's Secrets Store, where the bootstrap stack (`bootstrap/`) puts
 * it, and a deploy stops if it is not there. Locally, under `alchemy dev` and the
 * tests, the stack makes it in the simulator from `DURABLEHOOKS_OPERATORS`
 * in its environment.
 *
 * The keys environments' secrets are encrypted with are kept the same
 * way, a secret per version the keyring binds
 * (`adapters/secrets-store`'s `SecretsKeyring`): each made once by the
 * bootstrap stack, looked up when deployed, made in the simulator locally
 * (from its variable if set, else a development key of its own), and bound
 * to the environment Worker alone (`SecretsKeySecret`). A local stack may
 * be given another keyring (`DURABLEHOOKS_SECRETS_KEYRING`), for tests
 * that rotate the key; a deployed one may not.
 *
 * A stack under test runs every wait near zero, so no test waits on the
 * clock: each queue consumer's batch (`DURABLEHOOKS_QUEUE_BATCH_WAIT`), the
 * retries and the usage flush in milliseconds
 * (`DURABLEHOOKS_RETRY_SECONDS`, `DURABLEHOOKS_USAGE_FLUSH_SECONDS`), and
 * `dh login`'s asks and the spacing of code mails at none
 * (`DURABLEHOOKS_DEVICE_POLL_SECONDS`, `DURABLEHOOKS_CODE_MAIL_INTERVAL`).
 * A deployed stage refuses all of that: the first, fourth and fifth set at
 * all, the other two under a second.
 *
 * The API Worker and the dispatcher send only to public addresses
 * (`DestinationAddress.ts` in the routing context). A local stack, whose
 * receivers are on `localhost`, is told otherwise with
 * `DURABLEHOOKS_DESTINATIONS=any`; a deployed one may not be, since a
 * Worker cannot reach a private network over `fetch` anyway, and `any`
 * would only aim it at what is behind it.
 *
 * Billing is off unless `DURABLEHOOKS_BILLING` says otherwise, and off
 * with sign-in off whatever it says (`BillingSettings.ts` in the billing
 * context, read by the Workers that enforce plans). A local stack may give
 * Free a smaller allowance (`DURABLEHOOKS_FREE_ALLOWANCE`), so a test
 * passes it with a handful of webhooks; a deployed one may not.
 *
 * The `prod` stage keeps its state in Cloudflare's state store, because it
 * is deployed from CI, whose runners start with an empty `.alchemy/`. That
 * state also holds the secret Better Auth signs sessions with, so a deploy
 * that cannot find it would sign everyone out. Every other stage (dev, the
 * integration and end-to-end stacks) keeps it on disk and needs no account.
 * The choice is made from the stage, not a variable, so a deploy of `prod`
 * from a laptop finds the same state CI does.
 *
 * `prod`'s Workers that are reached have short names (`www`, `api`, `in`,
 * `admin`), so their `workers.dev` addresses can be typed and shown until
 * there is a domain. Each Worker decides its own from the stage. The stage
 * is written `"prod"` there too: change it here and there together.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import AdminWorker from "@durablehooks/admin/AdminWorker";
import * as DashboardOrigin from "@durablehooks/admin/DashboardOrigin";
import * as AdminOrigin from "@durablehooks/api-worker/AdminOrigin";
import ApiWorkerLive, { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as IngestOrigin from "@durablehooks/api-worker/IngestOrigin";
import * as SignInWaits from "@durablehooks/api-worker/SignInWaits";
import * as WebOrigin from "@durablehooks/api-worker/WebOrigin";
import * as Analytics from "@durablehooks/web/Analytics";
import * as Web from "@durablehooks/web/Build";
import * as DevTools from "@durablehooks/web/DevTools";
import * as SecretsKeySecret from "@durablehooks/secrets-store/SecretsKeySecret";
import * as SecretsKeyring from "@durablehooks/secrets-store/SecretsKeyring";
import AlerterWorker from "@durablehooks/alerter/AlerterWorker";
import * as AlerterWebOrigin from "@durablehooks/alerter/WebOrigin";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import BillingWorker from "@durablehooks/billing-worker/BillingWorker";
import MeterWorker from "@durablehooks/meter/MeterWorker";
import { ErrorTail } from "@durablehooks/notices-queue/ErrorTail";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as NotifierControlPlane from "@durablehooks/notifier/ControlPlane";
import NotifierWorker from "@durablehooks/notifier/NotifierWorker";
import * as NotifierWorkerNames from "@durablehooks/notifier/WorkerNames";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import * as Schedules from "@durablehooks/environment/Schedules";
import IngestWorker from "@durablehooks/ingest/IngestWorker";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import WebWorker from "@durablehooks/web/worker/WebWorker";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer, Option, Redacted } from "effect";

/** The stage `.github/workflows/deploy.yml` deploys on a merge to `main`. */
const productionStage = "prod";

/** Where the stack's state is kept, and the providers it deploys with. */
export const options = {
  providers: Cloudflare.providers(),
  state: Layer.unwrap(
    Effect.gen(function* () {
      const stage = yield* Alchemy.Stage;
      return stage === productionStage
        ? Cloudflare.state()
        : Alchemy.localState();
    }),
  ),
};

/**
 * Every Worker, made and bound to one another, answering where each that
 * is reached is served. Its services are given by `provided`; a test's
 * stack yields it beside a Worker of its own (`test/integration/Stack.ts`),
 * so no Worker for tests is ever part of the stack that is deployed.
 */
export const workers = Effect.gen(function* () {
  // The devtools are for `alchemy dev` only: a stack deployed with them
  // would serve a dashboard that reaches for a server on the visitor's
  // own machine, under a looser content security policy.
  const devtools = yield* DevTools.enabled;
  const local = (yield* Alchemy.AlchemyContext).dev;
  if (devtools && !local) {
    return yield* Effect.die(
      "DURABLEHOOKS_DEVTOOLS is for `alchemy dev` only. Unset it to deploy.",
    );
  }
  // A deployed Worker binds the keyring in code, the one the bootstrap
  // made keys for: another, given here, would bind keys the account may
  // not have, or seal with a version nothing else knows of.
  const keyring = yield* SecretsKeySecret.keyringOverride.pipe(Effect.orDie);
  if (Option.isSome(keyring) && !local) {
    return yield* Effect.die(
      `${SecretsKeyring.setting} is for a local stack only: a deployed stage binds the keyring in adapters/secrets-store/src/SecretsKeyring.ts. Unset it to deploy.`,
    );
  }
  // A deployed stage sends only to public addresses: `any` is for a
  // stack whose receivers are on this machine.
  const reach = yield* DestinationAddress.reach.pipe(Effect.orDie);
  if (reach === "any" && !local) {
    return yield* Effect.die(
      `${DestinationAddress.setting}=any is for a local stack only: a deployed stage sends only to public addresses. Unset it to deploy.`,
    );
  }
  const simulator = yield* Config.option(
    Config.String("DURABLEHOOKS_POLAR_SIMULATOR"),
  ).pipe(Effect.orDie);
  if (
    Option.isSome(simulator) &&
    (!local || !/^http:\/\/127\.0\.0\.1:\d+$/.test(simulator.value))
  )
    return yield* Effect.die(
      "Polar simulator requires a loopback address on a local stack",
    );
  const paid = yield* BillingSettings.enabled.pipe(Effect.orDie);
  if (paid && !local) {
    const sandbox = yield* Config.Boolean("DURABLEHOOKS_POLAR_SANDBOX").pipe(
      Config.withDefault(true),
      Effect.orDie,
    );
    if ((yield* Alchemy.Stage) === productionStage && sandbox)
      return yield* Effect.die(
        "Production billing requires live Polar settings",
      );
    // GitHub Actions supplies an empty string for an unset secret.
    for (const key of [
      "DURABLEHOOKS_POLAR_ACCESS_TOKEN",
      "DURABLEHOOKS_POLAR_WEBHOOK_SECRET",
    ]) {
      const secret = yield* Config.Redacted(key).pipe(Effect.orDie);
      if (!Redacted.value(secret).trim())
        return yield* Effect.die(key + " must not be empty");
    }
  }
  // Only local stacks may shrink the allowance for tests.
  const freeAllowance = yield* BillingSettings.freeAllowance.pipe(Effect.orDie);
  if (Option.isSome(freeAllowance) && !local) {
    return yield* Effect.die(
      `${BillingSettings.freeAllowanceSetting} is for a local stack only: a deployed stage gives Free the allowance in contexts/billing/src/domain/Plan.ts. Unset it to deploy.`,
    );
  }
  // A stack under test runs its waits near zero, so no test waits on the
  // clock: every queue's batch, the retries and the usage flush in
  // milliseconds, `dh login`'s asks and the spacing of code mails at
  // none. A deployed stage keeps each Worker's own.
  const localWaits = [
    ...(Option.isSome(yield* Effect.orDie(QueueBatchWait.override))
      ? [QueueBatchWait.setting]
      : []),
    ...(yield* Effect.orDie(SignInWaits.set)),
  ];
  if (localWaits.length > 0 && !local) {
    return yield* Effect.die(
      `${localWaits.join(", ")} ${localWaits.length === 1 ? "is" : "are"} for a local stack only. Unset to deploy.`,
    );
  }
  const underASecond = yield* Effect.orDie(Schedules.underASecondSet);
  if (underASecond.length > 0 && !local) {
    return yield* Effect.die(
      `A wait under a second in ${underASecond.join(", ")} is for a local stack only: a deployed stage retries and reports in whole seconds or more. Set a longer one to deploy.`,
    );
  }
  // Made before every other Worker, which names it as its Tail Worker.
  const { consumer: notifier } = yield* ErrorTail;
  const environmentHost = yield* EnvironmentHost;
  const ingest = yield* IngestWorker;
  const api = yield* ApiWorker;
  const dispatcher = yield* DispatcherWorker;
  const meter = yield* MeterWorker;
  const billing = yield* BillingWorker;
  const alerter = yield* AlerterWorker;
  // A web module that does not build stops the stack from starting.
  // With a PostHog project's token, the dashboard's script sends its
  // product analytics (`apps/web/src/Analytics.ts`); the web Worker reads
  // the same setting and passes them on.
  const analytics = Option.getOrElse(yield* Analytics.key, () => "");
  yield* Effect.promise(() => Web.build({ devtools, analytics }));
  const web = yield* WebWorker;
  const admin = yield* AdminWorker;

  // Each Worker that must name another's address is given it here, from
  // what Alchemy reports, so no address is ever written by hand. The web
  // and admin Workers bind the API Worker, so these are cycles, which
  // Alchemy resolves: the Workers are created, then given each other's.
  yield* WebOrigin.bind(api, web.url.as<string>());
  yield* AdminOrigin.bind(api, admin.url.as<string>());
  yield* IngestOrigin.bind(api, ingest.url.as<string>());
  // Only with mail: the link in an operator's sign-up invitation.
  yield* DashboardOrigin.bind(admin, web.url.as<string>());
  yield* NotifierControlPlane.bind(notifier, admin.url.as<string>());
  // The links in a tenant's alerts, to the dashboard.
  yield* AlerterWebOrigin.bind(alerter, web.url.as<string>());
  yield* NotifierWorkerNames.bind(notifier, {
    ingest: ingest.workerName,
    api: api.workerName,
    web: web.workerName,
    admin: admin.workerName,
    dispatcher: dispatcher.workerName,
    meter: meter.workerName,
    billing: billing.workerName,
    alerter: alerter.workerName,
    environment: environmentHost.workerName,
  });

  return {
    ingestUrl: ingest.url.as<string>(),
    apiUrl: api.url.as<string>(),
    webUrl: web.url.as<string>(),
    adminUrl: admin.url.as<string>(),
    notifierUrl: notifier.url.as<string>(),
  };
});

/** What the Workers are made with: `workers`, or a test's stack around it. */
export const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(ApiWorkerLive),
    Effect.provide(EnvironmentHostLive),
    // Outermost, so the Workers above are given it as they are made.
    Effect.provide(ErrorTail.layer(NotifierWorker)),
  );

export default Alchemy.Stack("Durablehooks", options, provided(workers));
