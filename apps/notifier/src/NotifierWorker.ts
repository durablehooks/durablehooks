/**
 * The notifier Worker: it takes notices off their queue, looks up what each
 * needs to read well, words it and posts it to Slack (docs/notices.md).
 *
 * A queue consumer, as the dispatcher and the meter are, and the only
 * Worker that reads the Slack settings (`DURABLEHOOKS_SLACK_WEBHOOK_URL`
 * and `DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL`, `SlackSettings.ts`): every
 * other Worker sends notices to the queue, and none of them holds a
 * webhook. With neither set it posts nothing, logs what it would have
 * posted, and acknowledges each notice.
 *
 * It binds the control database for its lookups, through tenancy's ports
 * (`DirectoryFacts.ts`): a creator's workspaces, an environment and its
 * workspace, a person's address, an API key's environment. Reads only.
 * And the stack gives it the control plane's address (`ControlPlane.ts`),
 * so a notice of what an operator did links to it.
 *
 * Batches of up to ten, gathered for at most five seconds: notices are
 * few, and a few seconds late is still news. They are posted one at a
 * time, since Slack takes about one message a second on a webhook. What
 * becomes of each message, and how often one is tried again, is decided
 * in `Messages.ts`; this file joins it to the queue, Slack and the
 * directory. It serves nothing: no address reaches it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as ApiKeyRepositoryD1 from "@durablehooks/d1/ApiKeyRepositoryD1";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import * as PeopleRepositoryD1 from "@durablehooks/d1/PeopleRepositoryD1";
import * as WorkspaceDirectoryRepositoryD1 from "@durablehooks/d1/WorkspaceDirectoryRepositoryD1";
import * as WorkspaceRepositoryD1 from "@durablehooks/d1/WorkspaceRepositoryD1";
import { Announcer } from "@durablehooks/notices/application/Announcer";
import { NoticeQueue } from "@durablehooks/notices-queue/NoticeQueueResource";
import * as SlackSettings from "@durablehooks/slack/SlackSettings";
import * as SlackWebhooks from "@durablehooks/slack/SlackWebhooks";
import { Effect, Layer, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import * as ControlPlane from "./ControlPlane.ts";
import * as DirectoryFacts from "./DirectoryFacts.ts";
import * as Messages from "./Messages.ts";

/** How the queue is consumed: see this file's comment and `Messages.ts`. */
const noticeBatches = {
  batchSize: 10,
  maxWaitTime: "5 seconds",
  maxRetries: Messages.maxRetries,
} as const;

export default class NotifierWorker extends Cloudflare.Worker<NotifierWorker>()(
  "Notifier",
  { main: import.meta.url },
  Effect.gen(function* () {
    const queue = yield* NoticeQueue;
    // Read here, where Alchemy binds them; a value that will not do stops
    // the stack when it is planned.
    const slack = yield* SlackSettings.settings;
    const control = yield* ControlDatabaseResource.bind;
    // Where the control plane is, bound by the stack: none while it is
    // planned, and then notices link to nothing.
    const controlPlane = yield* ControlPlane.adminOrigin;

    // Built here, once per isolate.
    const announcer = yield* Effect.gen(function* () {
      return yield* Announcer;
    }).pipe(
      Effect.provide(
        Announcer.layer.pipe(
          Layer.provide(
            SlackWebhooks.layer(slack).pipe(
              Layer.provide(FetchHttpClient.layer),
            ),
          ),
          Layer.provide(
            DirectoryFacts.layer(controlPlane).pipe(
              // The notifier only reads the directory: it never makes a
              // workspace, so it is given no way to.
              Layer.provide(
                Layer.mergeAll(
                  WorkspaceRepositoryD1.layer({
                    create: () =>
                      Effect.fail("the notifier does not make workspaces"),
                  }),
                  EnvironmentRepositoryD1.layer,
                  WorkspaceDirectoryRepositoryD1.layer,
                  PeopleRepositoryD1.layer,
                  ApiKeyRepositoryD1.layer,
                ),
              ),
              Layer.provide(Layer.succeed(ControlDatabase, control)),
              Layer.provide(SecureRandom.layerWebCrypto),
            ),
          ),
        ),
      ),
    );

    const handle = Messages.make({ announce: announcer.announce });

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      noticeBatches,
      (messages) => messages.pipe(Stream.runForEach(handle)),
    );

    return {};
  }).pipe(
    Effect.provide(Cloudflare.Queues.EventSourceLive),
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
  ),
) {}
