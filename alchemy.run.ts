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
 * the link in the mail an operator's sign-up invitation sends.
 *
 * Usage leaves each environment's object on a queue, as reports; the meter
 * Worker writes them to the ledger and tells each object what it holds
 * (docs/usage.md). It and the dispatcher consume queues and serve nothing.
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
 * The API Worker and the dispatcher send only to public addresses
 * (`DestinationAddress.ts` in the routing context). A local stack, whose
 * receivers are on `localhost`, is told otherwise with
 * `DURABLEHOOKS_DESTINATIONS=any`; a deployed one may not be, since a
 * Worker cannot reach a private network over `fetch` anyway, and `any`
 * would only aim it at what is behind it.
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
import AdminWorker from "@durablehooks/admin/AdminWorker";
import * as DashboardOrigin from "@durablehooks/admin/DashboardOrigin";
import * as AdminOrigin from "@durablehooks/api-worker/AdminOrigin";
import ApiWorkerLive, { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as IngestOrigin from "@durablehooks/api-worker/IngestOrigin";
import * as WebOrigin from "@durablehooks/api-worker/WebOrigin";
import * as Web from "@durablehooks/web/Build";
import * as DevTools from "@durablehooks/web/DevTools";
import * as SecretsKeySecret from "@durablehooks/secrets-store/SecretsKeySecret";
import * as SecretsKeyring from "@durablehooks/secrets-store/SecretsKeyring";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import MeterWorker from "@durablehooks/meter/MeterWorker";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import IngestWorker from "@durablehooks/ingest/IngestWorker";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import WebWorker from "@durablehooks/web/worker/WebWorker";
import * as Alchemy from "alchemy";
import { Effect, Layer, Option } from "effect";

/** The stage `.github/workflows/deploy.yml` deploys on a merge to `main`. */
const productionStage = "prod";

export default Alchemy.Stack(
  "Durablehooks",
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.gen(function* () {
        const stage = yield* Alchemy.Stage;
        return stage === productionStage
          ? Cloudflare.state()
          : Alchemy.localState();
      }),
    ),
  },
  Effect.gen(function* () {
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
    yield* EnvironmentHost;
    const ingest = yield* IngestWorker;
    const api = yield* ApiWorker;
    yield* DispatcherWorker;
    yield* MeterWorker;
    // A web module that does not build stops the stack from starting.
    yield* Effect.promise(() => Web.build({ devtools }));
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

    return {
      ingestUrl: ingest.url.as<string>(),
      apiUrl: api.url.as<string>(),
      webUrl: web.url.as<string>(),
      adminUrl: admin.url.as<string>(),
    };
  }).pipe(Effect.provide(ApiWorkerLive), Effect.provide(EnvironmentHostLive)),
);
