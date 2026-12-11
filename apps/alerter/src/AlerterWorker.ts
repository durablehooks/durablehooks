/**
 * The alerter Worker: it takes a tenant's alerts off the alerts queue,
 * which environments hand them off on, and sends each by its channel
 * (docs/definition.md, "Alerts"):
 *
 * - **By mail**, to the confirmed addresses of the environment's
 *   workspace's members, read from the control database when it is sent
 *   (`AlertAudienceD1`), through Email Sending (`adapters/email`'s
 *   `AlertMailer`), only on a deployment that sends mail
 *   (`DURABLEHOOKS_MAIL_FROM`). With sign-in off there are no members.
 * - **To the webhook**, whose address it asks the environment for at the
 *   moment it posts (`alertWebhook`, the one call that answers it: the
 *   object alone decrypts it), refuses where the deployment does not post
 *   to such an address (`DestinationAddress.refusal`, the dispatcher's
 *   rule, unless `DURABLEHOOKS_DESTINATIONS=any` on a local stack), and
 *   posts with a short timeout, following no redirect
 *   (`AlertWebhookHttp`). Nothing here logs or spans the address.
 *
 * What becomes of each message is decided in `Messages.ts`. It binds the
 * environment objects, the control database, the mail sender if there is
 * one, and the web origin the stack gives it, for links (`WebOrigin.ts`).
 * It serves nothing: no address reaches it. Its traces go to the
 * notifier, which tells whoever runs the service of its errors; a webhook
 * or a mail that fails is logged at warning level, since it is the
 * tenant's to put right.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlertDelivery } from "@durablehooks/alerts/application/AlertDelivery";
import { AlertMailer } from "@durablehooks/alerts/application/AlertMailer";
import {
  NotSentNow,
  Refused,
} from "@durablehooks/alerts/application/SendFailures";
import { WebhookUrls } from "@durablehooks/alerts/application/WebhookUrls";
import * as AlertAudienceD1 from "@durablehooks/d1/AlertAudienceD1";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as AlertMailerEmail from "@durablehooks/email/AlertMailer";
import { AlertQueue } from "@durablehooks/environment/AlertQueueResource";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import * as AlertWebhookHttp from "@durablehooks/http/AlertWebhookHttp";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as DestinationAddress from "@durablehooks/routing/domain/DestinationAddress";
import type { RuntimeContext } from "alchemy";
import {
  Config,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import * as Messages from "./Messages.ts";
import * as WebOrigin from "./WebOrigin.ts";

/** Whether the directory has workspaces and members to ask about. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
);

/**
 * How the queue is consumed: ten alerts at a time, gathered for a second
 * at most (an alert is news; a local stack may say less,
 * `QueueBatchWait.ts`), tried as `Messages.ts` says.
 */
const alertBatches = (maxWaitTime: Duration.Duration) =>
  ({
    batchSize: 10,
    maxWaitTime,
    maxRetries: Messages.maxRetries,
  }) as const;

/** How long a batch of alerts is gathered. */
const batchWait = QueueBatchWait.batchWait(Duration.seconds(1));

export default class AlerterWorker extends Cloudflare.Worker<AlerterWorker>()(
  "Alerter",
  // Its traces go to the notifier, which tells of the errors in them.
  Effect.map(ErrorTail.props, (tail) => ({ main: import.meta.url, ...tail })),
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const queue = yield* AlertQueue;
    // Read here, where Alchemy binds them.
    const signIn = yield* signInRequired;
    const reach = yield* Effect.orDie(DestinationAddress.reach);
    const control = yield* ControlDatabaseResource.bind;
    const mailer = yield* AlertMailerEmail.bind;
    const webOrigin = yield* WebOrigin.webOrigin;
    const maxWaitTime = yield* batchWait;

    // The webhook's address, asked of its environment as it is posted to,
    // with the runtime of the batch being handled.
    const WebhookUrlsLive = Layer.effect(
      WebhookUrls,
      Effect.map(Effect.context<RuntimeContext>(), (runtime) =>
        WebhookUrls.of({
          of: (environmentId) =>
            EnvironmentClient.make(environments, environmentId)
              .alertWebhook()
              .pipe(
                Effect.catchTag("EnvironmentGone", () =>
                  Effect.succeed(Option.none<Redacted.Redacted<string>>()),
                ),
                Effect.catchTag("WebhookUnreadable", () =>
                  Effect.fail(
                    new Refused({
                      reason:
                        "the webhook's address does not decrypt; it has to be set again",
                    }),
                  ),
                ),
                Effect.mapError((error) =>
                  error._tag === "Refused"
                    ? error
                    : new NotSentNow({
                        reason: `the environment could not answer (${error._tag})`,
                      }),
                ),
                Effect.flatMap((url) =>
                  Option.isSome(url) && reach === "public"
                    ? Option.match(
                        DestinationAddress.refusal(Redacted.value(url.value)),
                        {
                          onNone: () => Effect.succeed(url),
                          onSome: (refusal) =>
                            Effect.fail(
                              new Refused({
                                reason: `the webhook is not a public address (${refusal.kind})`,
                              }),
                            ),
                        },
                      )
                    : Effect.succeed(url),
                ),
                Effect.provideContext(runtime),
              ),
        }),
      ),
    );

    // Built for each batch: the webhook's address is asked in its runtime.
    const DeliveryLive = AlertDelivery.layer(webOrigin).pipe(
      Layer.provide(
        Layer.mergeAll(
          AlertAudienceD1.layerFor(signIn).pipe(
            Layer.provide(Layer.succeed(ControlDatabase, control)),
          ),
          WebhookUrlsLive,
          AlertWebhookHttp.layer.pipe(Layer.provide(FetchHttpClient.layer)),
          Option.match(mailer, {
            onNone: () => Layer.empty,
            onSome: (send) => Layer.succeed(AlertMailer, send),
          }),
        ),
      ),
    );

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      alertBatches(maxWaitTime),
      (messages) =>
        Effect.gen(function* () {
          const delivery = yield* AlertDelivery;
          const all = yield* Stream.runCollect(messages);
          yield* Messages.makeBatch(delivery.deliver)(all);
        }).pipe(Effect.provide(DeliveryLive)),
    );

    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.Email.SendBinding),
  ),
) {}
