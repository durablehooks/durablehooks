/**
 * The whole of Durablehooks as one stack: every Worker, and the Durable
 * Object they share.
 *
 * `bun run dev` runs it on this machine, in local simulators. A deploy puts
 * the same stack on Cloudflare.
 *
 * The dashboard's files are built here, before the Worker that serves them
 * is planned. This file runs however the stack is started, so a stack
 * never serves a dashboard older than its source, or none.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import ApiWorkerLive, { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as Dashboard from "@durablehooks/dashboard/Build";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import IngestWorker from "@durablehooks/ingest/IngestWorker";
import WebWorker from "@durablehooks/web/WebWorker";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

export default Alchemy.Stack(
  "Durablehooks",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    yield* EnvironmentHost;
    const ingest = yield* IngestWorker;
    const api = yield* ApiWorker;
    yield* DispatcherWorker;
    // A dashboard that does not build stops the stack from starting.
    yield* Effect.promise(() => Dashboard.build());
    const web = yield* WebWorker;

    return {
      ingestUrl: ingest.url.as<string>(),
      apiUrl: api.url.as<string>(),
      webUrl: web.url.as<string>(),
    };
  }).pipe(Effect.provide(ApiWorkerLive), Effect.provide(EnvironmentHostLive)),
);
