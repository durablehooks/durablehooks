/**
 * The dispatcher Worker: it takes deliveries off the queue, sends each one to
 * its destination, and reports the attempt back to the environment.
 *
 * Sending happens here, never in an environment object, because an
 * invocation may hold only six outgoing connections at once. A queue
 * consumer scales out by invocation; an object is a single thread that also
 * has to keep receiving.
 *
 * A message can arrive more than once. That is safe: an environment only
 * hands out a job for a delivery that is still pending, so a repeat finds
 * nothing to send. A paused environment hands out nothing either, and a
 * deleted one refuses: both messages are acknowledged and dropped, and the
 * paused environment's sweep queues the delivery again once it is resumed.
 * What becomes of each message is decided in
 * `Dispatch.ts`; this file joins it to the queue, the environments and the
 * sender.
 *
 * A destination's URL is checked again here, just before it is sent to
 * (`DestinationAddress.refusal`): routing is checked when it is applied,
 * but routing stored before the rule, or under another setting, can still
 * name an address that is not public. `DURABLEHOOKS_DESTINATIONS=any`
 * turns that off, which only a local stack may say, as its receivers are
 * on `localhost`. The sender itself (`adapters/http`, which `dh listen`
 * shares) knows nothing of it.
 */
import { RemovalPolicy } from "alchemy";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Actions from "@durablehooks/routing/domain/Actions";
import * as SlackSettings from "@durablehooks/slack/SlackSettings";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import * as LedgerD1 from "@durablehooks/slack/LedgerD1";
import * as Native from "./Actions.ts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { DeliveryDispatch } from "@durablehooks/environment/DispatchQueueResource";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import * as HttpSender from "@durablehooks/http/HttpSender";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import {
  Config,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import * as Dispatch from "./Dispatch.ts";

/** Cloudflare allows an invocation six outgoing connections at once. */
const maxConcurrentSends = 6;

export default class DispatcherWorker extends Cloudflare.Worker<DispatcherWorker>()(
  "Dispatcher",
  // Its traces go to the notifier, which tells of the errors in them. A
  // fetch to an address on one of the account's own zones goes in through
  // Cloudflare's front door, as anyone's would, rather than straight to the
  // zone's origin past its security settings.
  Effect.map(ErrorTail.props, (tail) => ({
    main: import.meta.url,
    compatibility: { flags: ["global_fetch_strictly_public"] },
    ...tail,
  })),
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const queue = yield* DeliveryDispatch;
    // Read here, in the outer Effect, so it is bound to the deployed Worker.
    const reach = yield* DestinationAddress.reach;
    const maxWaitTime = yield* QueueBatchWait.batchWait(Duration.seconds(1));

    const configured = yield* Actions.configured;
    const config = configured
      ? {
          ...configured,
          githubSecret: yield* Config.Redacted("DH_ACTION_GITHUB_SECRET"),
        }
      : undefined;
    if (config && !Redacted.value(config.githubSecret).length)
      return yield* Effect.die(
        "Configure DH_ACTION_GITHUB_SECRET for the dedicated GitHub webhook",
      );
    const actionLayer = yield* Effect.gen(function* () {
      if (!config) return undefined;
      const fixture =
        reach === "any"
          ? yield* Config.option(Config.String("DH_ACTION_SLACK_FIXTURE"))
          : Option.none<string>();
      const settings = SlackSettings.settingsOf({
        token: Option.some(
          Option.isSome(fixture)
            ? Redacted.make("xoxb-local")
            : yield* Config.Redacted("DH_ACTION_BOT_TOKEN"),
        ),
        apiUrl: fixture,
      });
      if (Result.isFailure(settings) || Option.isNone(settings.success))
        return yield* Effect.die("Configure a dedicated DH_ACTION_BOT_TOKEN");
      const d1 = yield* Cloudflare.D1.QueryDatabase(
        Cloudflare.D1.Database("ActionLedger", {
          migrations: "adapters/slack/migrations",
        }).pipe(RemovalPolicy.retain()),
      );
      const db = yield* Drizzle.D1(d1);
      return Layer.mergeAll(
        LedgerD1.layer(db),
        SlackApi.layer(settings.success).pipe(
          Layer.provide(FetchHttpClient.layer),
        ),
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
    });
    const handle = Dispatch.make({
      environment: (id) => EnvironmentClient.make(environments, id),
      send: (job, id) =>
        Actions.internal(job.url)
          ? Native.send(
              job,
              id,
              EnvironmentClient.make(environments, id),
              config,
            ).pipe(Effect.provide(actionLayer ?? Layer.empty))
          : HttpSender.send(job).pipe(Effect.provide(FetchHttpClient.layer)),
      refuse:
        reach === "public"
          ? (url) =>
              Actions.internal(url)
                ? Option.none()
                : Option.map(
                    DestinationAddress.refusal(url),
                    (found) => found.message,
                  )
          : () => Option.none(),
    });

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      { batchSize: 10, maxWaitTime, maxRetries: 10 },
      (messages) =>
        messages.pipe(
          Stream.mapEffect(handle, { concurrency: maxConcurrentSends }),
          Stream.runDrain,
        ),
    );

    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
  ),
) {}
