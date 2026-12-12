/**
 * The meter Worker: it takes the environments' usage reports off their
 * queue, writes them to the ledger (the Usage database), and tells each
 * environment which of its hours the ledger now holds (docs/usage.md,
 * "The meter Worker").
 *
 * A queue consumer, as the dispatcher is, with batches of up to a hundred
 * reports, the most Cloudflare gives a consumer: the ledger writes a batch
 * in a few statements, whatever its size. A batch that fails is delivered
 * again, a few times, and then moved to the dead-letter queue, which this
 * Worker consumes too, keeping each message in the ledger so the control
 * plane can say that reporting is failing. Nothing is lost by it: the
 * environments send what the ledger has not confirmed again.
 *
 * It binds the control database for two questions: which workspace each
 * environment of a batch belongs to (`OwnersD1`), the first time the
 * ledger sees it; and, with billing on, the plan of each workspace a batch
 * touched (`WorkspacePlanRepositoryD1`), for the terms each environment is
 * told with its settle (`Terms.ts`, docs/billing.md). With sign-in off
 * (`DURABLEHOOKS_AUTH=false`) there are no workspaces, nothing is asked,
 * and billing is off whatever `DURABLEHOOKS_BILLING` says.
 *
 * What becomes of each message is decided in `Batches.ts`; this file joins
 * it to the queues, the ledger and the environments. It serves nothing:
 * no address reaches it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Plans } from "@durablehooks/billing/application/Plans";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import * as OwnersD1 from "@durablehooks/d1/OwnersD1";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as UsageDatabaseResource from "@durablehooks/d1/UsageDatabaseResource";
import * as WorkspacePlanRepositoryD1 from "@durablehooks/d1/WorkspacePlanRepositoryD1";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import {
  UsageReportDeadLetters,
  UsageReportQueue,
} from "@durablehooks/environment/UsageReportQueueResource";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import { Config, Duration, Effect, Layer, Stream } from "effect";
import * as Batches from "./Batches.ts";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import * as Terms from "./Terms.ts";

/** Whether the directory has workspaces to ask about. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
);

/**
 * How a batch is consumed: up to a hundred reports, gathered for at most
 * two seconds (unless a local stack says otherwise, `QueueBatchWait.ts`),
 * tried five times before it is dead-lettered. A report is minutes behind
 * its counts anyway; the wait lets a burst share one write.
 */
const reportBatches = { batchSize: 100, maxRetries: 5 } as const;

/** How long a batch of reports, or of dead letters, is gathered. */
const batchWait = QueueBatchWait.batchWait(Duration.seconds(2));

export default class MeterWorker extends Cloudflare.Worker<MeterWorker>()(
  "Meter",
  // Its traces go to the notifier, which tells of the errors in them.
  Effect.map(ErrorTail.props, (tail) => ({ main: import.meta.url, ...tail })),
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const reports = yield* UsageReportQueue;
    const deadLetters = yield* UsageReportDeadLetters;
    const signIn = yield* signInRequired;
    // Read here, so Alchemy binds both to the deployed Worker.
    const billing = yield* BillingSettings.enabled;
    const catalog = yield* BillingSettings.catalog;
    const usage = yield* UsageDatabaseResource.bind;
    const control = yield* ControlDatabaseResource.bind;
    const maxWaitTime = yield* batchWait;

    // Built here, once per isolate.
    const { ledger, reads, plans } = yield* Effect.all({
      ledger: Ledger,
      reads: UsageReads,
      plans: Plans,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Ledger.layer,
          UsageReads.layer,
          Plans.layer(catalog).pipe(
            Layer.provide(WorkspacePlanRepositoryD1.layer),
          ),
        ).pipe(
          Layer.provide(LedgerRepositoryD1.layer),
          Layer.provide(OwnersD1.layerFor(signIn)),
          Layer.provide(Layer.succeed(UsageDatabase, usage)),
          Layer.provide(Layer.succeed(ControlDatabase, control)),
        ),
      ),
    );

    const batches = Batches.make({
      record: ledger.record,
      deadLetter: ledger.deadLetter,
      terms: Terms.make({
        enabled: billing,
        ownersOf: reads.ownersOf,
        workspaces: reads.workspaces,
        plansOf: plans.ofMany,
        accounts: Subscriptions.make(control).list,
        catalog,
      }),
      settle: (settlement, terms) =>
        EnvironmentClient.make(
          environments,
          settlement.environmentId,
        ).settleUsage(settlement.hours, terms),
    });

    yield* Cloudflare.Queues.consumeQueueMessages(
      reports,
      { ...reportBatches, maxWaitTime, deadLetterQueue: deadLetters },
      (messages) =>
        Stream.runCollect(messages).pipe(Effect.flatMap(batches.reports)),
    );

    yield* Cloudflare.Queues.consumeQueueMessages(
      deadLetters,
      { batchSize: 100, maxWaitTime },
      (messages) =>
        Stream.runCollect(messages).pipe(Effect.flatMap(batches.deadLetters)),
    );

    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
  ),
) {}
