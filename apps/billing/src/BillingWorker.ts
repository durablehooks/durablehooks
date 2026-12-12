import { sweepSize } from "@durablehooks/billing/application/SubscriptionRepository";
/** D1 retains work across queue failures. The scheduled sweep also catches
 * a missed webhook, an idle grant expiring or a late usage report. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Settings from "@durablehooks/billing/domain/BillingSettings";
import {
  collect,
  BillingMail,
} from "@durablehooks/billing/application/Collection";
import { PaymentFailure } from "@durablehooks/billing/application/PaymentProvider";
import * as Control from "@durablehooks/d1/ControlDatabaseResource";
import * as Usage from "@durablehooks/d1/UsageDatabaseResource";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import * as Ledger from "@durablehooks/d1/BillingLedgerD1";
import * as Mailer from "@durablehooks/email/AlertMailer";
import {
  BillingQueue,
  BillingDead,
} from "@durablehooks/environment/BillingQueueResource";
import { Environment } from "@durablehooks/environment/Environment";
import * as Client from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import { Terms } from "@durablehooks/environment/Terms";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as Polar from "@durablehooks/polar/Polar";
import { Clock, Duration, Effect, Option, Schema, Stream } from "effect";

export default class BillingWorker extends Cloudflare.Worker<BillingWorker>()(
  "Billing",
  Effect.map(ErrorTail.props, (tail) => ({ main: import.meta.url, ...tail })),
  Effect.gen(function* () {
    const maxWaitTime = yield* QueueBatchWait.batchWait(Duration.seconds(1));
    const enabled = yield* Settings.enabled;
    const catalog = yield* Settings.catalog;
    const polar = enabled ? yield* Polar.settings : undefined;
    const repo = Subscriptions.make(yield* Control.bind);
    const ledger = Ledger.make(yield* Usage.bind);
    const objects = yield* Environment.from(EnvironmentHost);
    const queue = yield* BillingQueue;
    const dead = yield* BillingDead;
    const sender = yield* Cloudflare.Queues.WriteQueue(BillingQueue);
    const mailer = yield* Mailer.bind;
    const run = collect({
      repo,
      ledger,
      catalog,
      provider: polar ? Polar.make(polar) : undefined,
      mail: Option.getOrUndefined(
        Option.map(mailer, (m) =>
          BillingMail.of({
            send: (to, subject, text) =>
              m
                .send({
                  to,
                  subject,
                  text,
                  html:
                    "<p>" +
                    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;") +
                    "</p>",
                })
                .pipe(
                  Effect.mapError(
                    () => new PaymentFailure({ operation: "mail" }),
                  ),
                ),
          }),
        ),
      ),
      tell: (id, terms, decidedAt, scope) =>
        Client.make(objects, id)
          .applyTerms(new Terms({ ...terms, decidedAt, ...scope }))
          .pipe(Effect.catchTag("EnvironmentGone", () => Effect.void)),
    });
    const page = Schema.is(
      Schema.Struct({ at: Schema.Int, after: Schema.String }),
    );
    const sweep = Effect.fn("Billing.sweep")(function* (
      at: number,
      after: string = "",
    ) {
      const ids = yield* repo.due(at, after);
      yield* Effect.forEach(ids, (id) => sender.send(id), {
        concurrency: 5,
        discard: true,
      });
      const last = ids.at(-1);
      if (last && ids.length === sweepSize)
        yield* sender.send({ at, after: last });
    });
    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      { batchSize: 5, maxWaitTime, maxRetries: 4, deadLetterQueue: dead },
      (messages) =>
        Stream.runForEach(messages, (message) => {
          const id = message.body;
          if (!enabled || (typeof id !== "string" && !page(id)))
            return Effect.sync(() => message.ack());
          return Effect.gen(function* () {
            if (typeof id === "string") yield* run(id);
            else yield* sweep(id.at, id.after);
          }).pipe(
            Effect.matchCauseEffect({
              onSuccess: () => Effect.sync(() => message.ack()),
              onFailure: () =>
                Effect.logError("Billing reconciliation failed").pipe(
                  Effect.andThen(Effect.sync(() => message.retry())),
                ),
            }),
          );
        }),
    );
    yield* Cloudflare.Queues.consumeQueueMessages(
      dead,
      { batchSize: 10 },
      (messages) =>
        Stream.runForEach(messages, (message) =>
          Effect.logError("Billing reconciliation exhausted its retries").pipe(
            Effect.andThen(Effect.sync(() => message.ack())),
          ),
        ),
    );
    yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
      !enabled
        ? Effect.void
        : Clock.currentTimeMillis.pipe(
            Effect.flatMap((at) => sweep(at)),
            Effect.catchCause(() => Effect.logError("Billing sweep failed")),
          ),
    );
    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.Workers.CronEventSourceLive),
    Effect.provide(Cloudflare.Queues.WriteQueueBinding),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.Email.SendBinding),
  ),
) {}
