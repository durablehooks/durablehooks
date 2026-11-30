/**
 * The notices queue, and the form a notice takes on it (docs/notices.md,
 * "The queue").
 *
 * Every Worker that sees something worth telling whoever runs the service
 * (the API Worker, and later the admin Worker and the environment object)
 * puts a notice on it; the notifier Worker takes them off and posts them to
 * Slack. A queue, and not a call to Slack, because a request must never
 * wait on Slack, an object never makes outgoing calls (docs/definition.md,
 * "Queue consumers send; objects never do"), retries come from the queue,
 * and only the notifier holds the Slack webhook. It is declared here, in an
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
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Notice } from "@durablehooks/notices/domain/Notice";
import { Schema } from "effect";

/** The same jurisdiction as the stack's other queues and its databases. */
const jurisdiction = "eu";

export const NoticeQueue = Cloudflare.Queues.Queue("NoticesEu", {
  jurisdiction,
});

/** A notice as a message carries it: its JSON form. */
export const NoticeMessage = Schema.toCodecJson(Notice);
