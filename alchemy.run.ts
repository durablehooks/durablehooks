/**
 * The whole of Durablehooks as one stack: every Worker, and the Durable
 * Object they share.
 *
 * `bun run dev` runs it on this machine, in local simulators. A deploy puts
 * the same stack on Cloudflare.
 *
 * The stylesheet and the dashboard's script are built here, before the
 * Worker that serves them is planned. This file runs however the stack is
 * started, so a stack never serves files older than their source, or none.
 *
 * Where one Worker is served is told to another here too: the API Worker is
 * given the web Worker's address and the ingest Worker's, from the `url`
 * Alchemy reports for each (`WebOrigin.ts`, `IngestOrigin.ts`). Clients ask
 * the API where ingest is; nobody else is told.
 *
 * The `prod` stage keeps its state in Cloudflare's state store, because it
 * is deployed from CI, whose runners start with an empty `.alchemy/`. That
 * state also holds the secret Better Auth signs sessions with, so a deploy
 * that cannot find it would sign everyone out. Every other stage (dev, the
 * integration and end-to-end stacks) keeps it on disk and needs no account.
 * The choice is made from the stage, not a variable, so a deploy of `prod`
 * from a laptop finds the same state CI does.
 *
 * `prod`'s public Workers have short names (`www`, `api`, `in`), so their
 * `workers.dev` addresses can be typed and shown until there is a domain.
 * A Worker's props cannot see the stage, so the switch is a variable,
 * `DURABLEHOOKS_SHORT_NAMES`, and the stage is checked against it here: a
 * deploy of `prod` without it would replace every one of those Workers
 * with a long-named one, and another stage with it would replace `prod`'s.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import ApiWorkerLive, { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as IngestOrigin from "@durablehooks/api-worker/IngestOrigin";
import * as WebOrigin from "@durablehooks/api-worker/WebOrigin";
import * as Web from "@durablehooks/web/Build";
import * as DevTools from "@durablehooks/web/DevTools";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import IngestWorker from "@durablehooks/ingest/IngestWorker";
import WebWorker from "@durablehooks/web/worker/WebWorker";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer } from "effect";

/** The stage `.github/workflows/deploy.yml` deploys on a merge to `main`. */
const productionStage = "prod";

/** Whether the public Workers take their short names. See the top. */
const shortNames = Config.Boolean("DURABLEHOOKS_SHORT_NAMES").pipe(
  Config.withDefault(false),
);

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
    if (devtools && !(yield* Alchemy.AlchemyContext).dev) {
      return yield* Effect.die(
        "DURABLEHOOKS_DEVTOOLS is for `alchemy dev` only. Unset it to deploy.",
      );
    }
    const stage = yield* Alchemy.Stage;
    if ((yield* shortNames) !== (stage === productionStage)) {
      return yield* Effect.die(
        stage === productionStage
          ? `Set DURABLEHOOKS_SHORT_NAMES=true to deploy ${productionStage}: its Workers are named www, api and in.`
          : `DURABLEHOOKS_SHORT_NAMES is for ${productionStage} only: those names are its Workers'.`,
      );
    }
    yield* EnvironmentHost;
    const ingest = yield* IngestWorker;
    const api = yield* ApiWorker;
    yield* DispatcherWorker;
    // A web module that does not build stops the stack from starting.
    yield* Effect.promise(() => Web.build({ devtools }));
    const web = yield* WebWorker;

    // Each Worker that must name another's address is given it here, from
    // what Alchemy reports, so no address is ever written by hand. The web
    // Worker binds the API Worker, so this one is a cycle, which Alchemy
    // resolves: both Workers are created, then given each other's.
    yield* WebOrigin.bind(api, web.url.as<string>());
    yield* IngestOrigin.bind(api, ingest.url.as<string>());

    return {
      ingestUrl: ingest.url.as<string>(),
      apiUrl: api.url.as<string>(),
      webUrl: web.url.as<string>(),
    };
  }).pipe(Effect.provide(ApiWorkerLive), Effect.provide(EnvironmentHostLive)),
);
