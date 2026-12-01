/**
 * Where Acme says what it found, in its own words (`domain/Notice.ts`): a
 * Slack channel's incoming webhook, `ACME_SLACK_WEBHOOK_URL`. The port the
 * use case posts through; `adapters/SlackHttp.ts` posts over HTTP, or,
 * with no webhook set, posts nothing.
 *
 * Acme has its own, written here, rather than the service's notifier's:
 * it imports nothing of the service, so that it would notice the service
 * changing, and it is what says the service is down.
 */
import { Context, type Effect, Schema } from "effect";
import type { SlackText } from "../domain/Notice.ts";

/**
 * Slack did not take a post. `again`: it may take it later (no answer, a
 * 429 or a 5xx), so what it said is told again by a later tick; otherwise
 * it refused it for good (a revoked webhook, an archived channel), and
 * asking again would be refused too.
 */
export class SlackError extends Schema.TaggedError<SlackError>()("SlackError", {
  /** The status Slack answered with; `null` when it did not answer. */
  status: Schema.NullOr(Schema.Int),
  again: Schema.Boolean,
  message: Schema.String,
}) {}

/**
 * What came of a post Slack did not refuse: `posted`, Slack took it; or
 * `disabled`, no webhook is set, so nothing was sent, and the post is
 * settled without being counted as one Slack took.
 */
export type Posted = "posted" | "disabled";

export class Slack extends Context.Service<
  Slack,
  {
    readonly post: (message: SlackText) => Effect.Effect<Posted, SlackError>;
  }
>()("acme/application/Slack") {}
