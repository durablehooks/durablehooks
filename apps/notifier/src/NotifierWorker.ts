/**
 * The notifier Worker: it takes notices off their queue, looks up what each
 * needs to read well, words it and posts it to Slack; and on a schedule it
 * checks the service and says what it found (docs/notices.md).
 *
 * A queue consumer, as the dispatcher and the meter are, and the only
 * Worker that posts to Slack: it holds the Slack app's token
 * (`DURABLEHOOKS_SLACK_BOT_TOKEN`, `SlackSettings.ts`) and posts through
 * its Web API (`SlackApi.ts`); every other Worker sends notices to the
 * queue. (The admin Worker holds the token too, only to list the channels
 * an operator chooses from.) Which channels it posts to, operators choose
 * in the control plane: it reads their choice from the control database,
 * `notice_channels`, kept 30 seconds (`CachedChannelChoices.ts`), so a
 * change is used within half a minute. With no token, or no channels
 * chosen, it posts nothing, logs it, and acknowledges each notice.
 *
 * It binds the control database, through tenancy's ports, for its
 * lookups (`DirectoryFacts.ts`: a creator's workspaces, an environment
 * and its workspace, a person's address, an API key's environment) and its
 * checks (accounts made by domain, how many there are, the operator log),
 * and for two tables of its own: `notice_cooldowns`, what it has said of
 * each thing its checks found and of each error, and `notice_threads`,
 * the threads it keeps in Slack (`ThreadsD1.ts`), so a notice can reply
 * under the one before it and edit it. And the stack gives it the control
 * plane's address (`ControlPlane.ts`), so a notice of what an operator did
 * links to it.
 *
 * Its scheduled jobs (`Jobs.ts`, cron triggers in UTC) read more:
 *
 * - the Usage database, the ledger, through `UsageReads` (docs/usage.md),
 *   for the digest and the spikes, storage and reports not recorded;
 * - the operators' list, `DURABLEHOOKS_OPERATORS`, bound read-only as the
 *   admin and API Workers bind it (`adapters/secrets-store`), to say when
 *   it cannot be read;
 * - the canary, with `DURABLEHOOKS_CANARY_URL` and
 *   `DURABLEHOOKS_CANARY_TOKEN`, as the admin Worker reads it
 *   (`@durablehooks/api/CanaryClient`), to say when it has stopped. Neither
 *   set is no canary, and nothing to say about one.
 *
 * Findings are posted from the job itself; the digest goes on the notices
 * queue, which this Worker also sends to, and comes back to it there.
 *
 * Batches of up to ten, gathered for at most five seconds: notices are
 * few, and a few seconds late is still news. A local stack gathers them
 * for less (`DURABLEHOOKS_QUEUE_BATCH_WAIT`, `QueueBatchWait.ts`), as it
 * does every queue's: the integration and end-to-end stacks for none,
 * since a test that waits for a notice would otherwise wait out the five
 * seconds every time. They are posted one at a time, since Slack takes about one message a second in a channel. What
 * becomes of each message, and how often one is tried again, is decided
 * in `Messages.ts`; this file joins it to the queue, Slack, the databases
 * and the schedule. It serves nothing: no address reaches it but, under
 * `alchemy dev` and the tests, the local runtime's route that runs a cron
 * trigger by hand.
 *
 * Everything is built here, once per isolate. Nothing kept between runs
 * holds work in flight (docs/pitfalls.md, "A request never waits on work another
 * request started"): the operators' list keeps only a list it finished
 * reading.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as CanaryClient from "@durablehooks/api/CanaryClient";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import * as CachedChannelChoices from "@durablehooks/d1/CachedChannelChoices";
import * as ChannelChoicesD1 from "@durablehooks/d1/ChannelChoicesD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as CooldownRepositoryD1 from "@durablehooks/d1/CooldownRepositoryD1";
import * as ErrorCooldownsD1 from "@durablehooks/d1/ErrorCooldownsD1";
import * as ThreadsD1 from "@durablehooks/d1/ThreadsD1";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import * as OperatorLogRepositoryD1 from "@durablehooks/d1/OperatorLogRepositoryD1";
import * as PeopleRepositoryD1 from "@durablehooks/d1/PeopleRepositoryD1";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as UsageDatabaseResource from "@durablehooks/d1/UsageDatabaseResource";
import * as WorkspaceDirectoryRepositoryD1 from "@durablehooks/d1/WorkspaceDirectoryRepositoryD1";
import * as WorkspaceRepositoryD1 from "@durablehooks/d1/WorkspaceRepositoryD1";
import { Alerting } from "@durablehooks/notices/application/Alerting";
import { Announcer } from "@durablehooks/notices/application/Announcer";
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import { ErrorAlerts } from "@durablehooks/notices/application/ErrorAlerts";
import { Notices } from "@durablehooks/notices/application/Notices";
import { Threads } from "@durablehooks/notices/application/Threads";
import { NoticeQueue } from "@durablehooks/notices-queue/NoticeQueueResource";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as QueuedNotices from "@durablehooks/notices-queue/QueuedNotices";
import * as OperatorListSecret from "@durablehooks/secrets-store/OperatorListSecret";
import * as SlackSettings from "@durablehooks/slack/SlackSettings";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { OperatorLogRepository } from "@durablehooks/tenancy/application/OperatorLogRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { Duration, Effect, Layer, Stream } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import * as ControlPlane from "./ControlPlane.ts";
import * as DirectoryFacts from "./DirectoryFacts.ts";
import * as Jobs from "./Jobs.ts";
import * as Messages from "./Messages.ts";
import * as Tail from "./Tail.ts";
import * as WorkerNames from "./WorkerNames.ts";

/**
 * How long a batch is gathered: five seconds unless a local stack says
 * otherwise. Read in the outer Effect, where the consumer is made: only
 * the deploy reads it.
 */
const batchWait = QueueBatchWait.batchWait(Duration.seconds(5));

/** How the queue is consumed: see this file's comment and `Messages.ts`. */
const noticeBatches = (maxWaitTime: Duration.Duration) =>
  ({
    batchSize: 10,
    maxWaitTime,
    maxRetries: Messages.maxRetries,
  }) as const;

export default class NotifierWorker extends Cloudflare.Worker<NotifierWorker>()(
  "Notifier",
  { main: import.meta.url },
  Effect.gen(function* () {
    const queue = yield* NoticeQueue;
    // Read here, where Alchemy binds them; a value that will not do stops
    // the stack when it is planned.
    const slack = yield* SlackSettings.settings;
    const canary = yield* CanaryClient.settings;
    const control = yield* ControlDatabaseResource.bind;
    const usage = yield* UsageDatabaseResource.bind;
    const operators = yield* OperatorListSecret.bind;
    // The digest is sent to the queue this Worker takes notices off.
    const notices = yield* QueuedNotices.bind;
    // Where the control plane is, bound by the stack: none while it is
    // planned, and then notices link to nothing.
    const controlPlane = yield* ControlPlane.adminOrigin;
    // What each Worker it hears errors from is called, bound by the stack.
    const workerNames = yield* WorkerNames.names;

    // The directory, read only, and the notifier's own tables. It never
    // makes a workspace, so it is given no way to.
    const directory = Layer.mergeAll(
      WorkspaceRepositoryD1.layer({
        create: () => Effect.fail("the notifier does not make workspaces"),
      }),
      EnvironmentRepositoryD1.layer,
      WorkspaceDirectoryRepositoryD1.layer,
      PeopleRepositoryD1.layer,
      ApiKeyRepositoryD1.layer,
      OperatorLogRepositoryD1.layer,
      CooldownRepositoryD1.layer,
      ErrorCooldownsD1.layer,
      ThreadsD1.layer,
    ).pipe(
      Layer.provide(Layer.succeed(ControlDatabase, control)),
      Layer.provide(SecureRandom.layerWebCrypto),
    );

    // The operators' choice of channels, kept for the isolate's life: built
    // here, once, so what it read is kept between invocations.
    const choices = yield* Effect.gen(function* () {
      return yield* CachedChannelChoices.make(yield* ChannelChoices);
    }).pipe(
      Effect.provide(
        ChannelChoicesD1.layer.pipe(
          Layer.provide(Layer.succeed(ControlDatabase, control)),
        ),
      ),
    );

    const announcer = Announcer.layer(notices.send).pipe(
      Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
      Layer.provide(Layer.succeed(ChannelChoices, choices)),
      Layer.provide(
        SlackApi.layer(slack).pipe(Layer.provide(FetchHttpClient.layer)),
      ),
      Layer.provide(DirectoryFacts.layer(controlPlane)),
    );

    const services = yield* Effect.context<
      | Announcer
      | Alerting
      | ErrorAlerts
      | Notices
      | UsageReads
      | OperatorList
      | CanaryClient.Canary
      | PeopleRepository
      | WorkspaceDirectoryRepository
      | EnvironmentRepository
      | OperatorLogRepository
      | Threads
    >().pipe(
      Effect.provide(
        Layer.mergeAll(
          announcer,
          Alerting.layer.pipe(Layer.provide(announcer)),
          ErrorAlerts.layer.pipe(Layer.provide(announcer)),
          UsageReads.layer.pipe(
            Layer.provide(LedgerRepositoryD1.layer),
            Layer.provide(Layer.succeed(UsageDatabase, usage)),
          ),
          Layer.succeed(Notices, notices),
          Layer.succeed(OperatorList, operators),
          CanaryClient.Canary.layer(canary).pipe(
            Layer.provide(FetchHttpClient.layer),
          ),
        ).pipe(Layer.provideMerge(directory)),
      ),
    );

    const handle = Messages.makeBatch({
      announce: (notice) =>
        notice._tag === "RetireDeploy"
          ? Threads.resumeRetirement(notice).pipe(
              Effect.provide(Digest.layerWebCrypto),
              Effect.provideContext(services),
            )
          : Effect.flatMap(Announcer, (announcer) =>
              announcer.announce(notice),
            ).pipe(Effect.provideContext(services)),
      seen: (groups) =>
        Effect.flatMap(ErrorAlerts, (alerts) => alerts.seen(groups)).pipe(
          Effect.provideContext(services),
        ),
    });

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      noticeBatches(yield* batchWait),
      (messages) => messages.pipe(Stream.runCollect, Effect.flatMap(handle)),
    );

    // Every other Worker's trace, after each of its invocations: the
    // errors in it go on the queue above (`Tail.ts`).
    yield* Tail.listen(
      Tail.handle({
        notices,
        workerOf: WorkerNames.workerOf(workerNames),
      }),
    );

    // Each job logs its own failures: the event source would swallow them.
    yield* Cloudflare.Workers.cron(Jobs.schedules.everyFiveMinutes, () =>
      Jobs.everyFiveMinutes.pipe(Effect.provideContext(services)),
    );
    yield* Cloudflare.Workers.cron(Jobs.schedules.hourly, () =>
      Jobs.hourly.pipe(Effect.provideContext(services)),
    );
    yield* Cloudflare.Workers.cron(Jobs.schedules.daily, () =>
      Jobs.daily.pipe(Effect.provideContext(services)),
    );

    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.Workers.CronEventSourceLive),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.SecretsStore.ReadSecretBinding),
    Effect.provide(Cloudflare.Queues.WriteQueueBinding),
  ),
) {}
