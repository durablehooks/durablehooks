/**
 * The notices queue, and the form a notice takes on it (docs/notices.md,
 * "The queue").
 *
 * Every Worker that sees something worth telling whoever runs the service
 * (the API Worker, the admin Worker and the environment object)
 * puts a notice on it; the notifier Worker takes them off and posts them to
 * Slack. A queue, and not a call to Slack, because a request must never
 * wait on Slack, an object never makes outgoing calls (docs/definition.md,
 * "Queue consumers send; objects never do"), retries come from the queue,
 * and only the notifier holds the Slack token. It is declared here, in an
 * adapter, rather than in any one app, because several apps bind it and
 * apps do not import each other.
 *
 * A notice is its JSON form (`NoticeMessage`), as every value that crosses
 * a queue is. It carries an account's email address, so the queue is in
 * the EU, as the stack's data is (`apps/environment/src/Jurisdiction.ts`,
 * which an adapter cannot import, names the same jurisdiction).
 *
 * It has no dead-letter queue: a notice that runs out of retries is logged
 * by the notifier and dropped (`apps/notifier/src/Messages.ts`). A notice
 * is worth a few tries over an hour, not keeping.
 *
 * CI sends to it too, from outside the stack: each deploy's start and end
 * (`DeployStarted`, `DeployEnded`), over Cloudflare's API
 * (`.github/workflows/deploy.yml`), which addresses a queue by its ID. CI
 * finds the ID by the queue's name, so on `prod` the name is fixed
 * (`prodName`) rather than Alchemy's, which ends in a random suffix. Every
 * other stage keeps Alchemy's own, so two stages never share a queue.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Notice } from "@durablehooks/notices/domain/Notice";
import { RetireDeploy } from "@durablehooks/notices/domain/RetireDeploy";
import { Stage } from "alchemy";
import { Effect, Option, Schema } from "effect";

/** The same jurisdiction as the stack's other queues and its databases. */
const jurisdiction = "eu" as const;

/** The queue's name on `prod`, which `deploy.yml` finds it by. */
export const prodName = "durablehooks-notices";

export const NoticeQueue = Cloudflare.Queues.Queue(
  "NoticesEu",
  Effect.map(Effect.serviceOption(Stage), (stage) => ({
    jurisdiction,
    ...(Option.contains(stage, "prod") ? { name: prodName } : {}),
  })),
);

/** Cleanup uses the same queue and cannot be rendered as a notice. */
export const NoticeMessage = Schema.toCodecJson(
  Schema.Union([Notice, RetireDeploy]),
);
export type NoticeMessage = typeof NoticeMessage.Type;
