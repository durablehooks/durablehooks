/** Shared deployment resources for the hosted and single-workspace stacks. */
import * as Cloudflare from "@alchemy.run/cloudflare";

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
import MeterWorker from "@durablehooks/meter/MeterWorker";
import { ErrorTail } from "@durablehooks/notices-queue/ErrorTail";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import NotifierWorker from "@durablehooks/notifier/NotifierWorker";
import DirectoryLive from "@durablehooks/directory/DirectoryLive";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import * as Schedules from "@durablehooks/environment/Schedules";
import IngestWorker from "@durablehooks/ingest/IngestWorker";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import WebWorker from "@durablehooks/web/worker/WebWorker";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer, Option } from "effect";

/** The stage `.github/workflows/deploy.yml` deploys on a merge to `main`. */
export const productionStage = "prod";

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
 * Build the shared Workers and bind the tenant-facing origins.
 */
export const core = (admin: boolean) =>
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
    const hooksSimulator = yield* Config.option(
      Config.String("DURABLEHOOKS_CONNECTION_SIMULATOR"),
    ).pipe(Effect.orDie);
    if (
      Option.isSome(hooksSimulator) &&
      (!local || !/^http:\/\/127\.0\.0\.1:\d+$/.test(hooksSimulator.value))
    ) {
      return yield* Effect.die(
        "The connection simulator requires a loopback address on a local stack",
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
    const alerter = yield* AlerterWorker;
    // A web module that does not build stops the stack from starting.
    // With a PostHog project's token, the dashboard's script sends its
    // product analytics (`apps/web/src/Analytics.ts`); the web Worker reads
    // the same setting and passes them on.
    const analytics = Option.getOrElse(yield* Analytics.key, () => "");
    yield* Effect.promise(() => Web.build({ devtools, analytics, admin }));
    const web = yield* WebWorker;
    yield* WebOrigin.bind(api, web.url.as<string>());
    yield* IngestOrigin.bind(api, ingest.url.as<string>());
    yield* IngestOrigin.bind(web, ingest.url.as<string>());
    yield* AlerterWebOrigin.bind(alerter, web.url.as<string>());
    return {
      notifier,
      environmentHost,
      ingest,
      api,
      dispatcher,
      meter,
      alerter,
      web,
    };
  });

/** What the Workers are made with: `workers`, or a test's stack around it. */
export const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(ApiWorkerLive),
    Effect.provide(EnvironmentHostLive),
    Effect.provide(DirectoryLive),
    // Outermost, so the Workers above are given it as they are made.
    Effect.provide(ErrorTail.layer(NotifierWorker)),
  );
