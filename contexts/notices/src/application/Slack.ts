/**
 * The port the notifier posts through: `post(channel, message)`.
 *
 * How a post can fail decides what becomes of the notice, so the two ways
 * are told apart here, and the adapter sorts each answer into one of them
 * (`adapters/slack`):
 *
 * - `SlackUnavailable`: Slack could not take it now (no answer, a timeout,
 *   a 429, a 5xx). The notice is tried again later, by the queue.
 * - `SlackRejected`: Slack refused it and will refuse it again (a 4xx
 *   other than 429: a webhook revoked, a channel archived). It is logged
 *   and dropped, never tried for ever.
 *
 * Neither carries the webhook's address, which is the credential, nor the
 * message: only what Slack's answer said of itself.
 */
import { Context, type Effect, Schema } from "effect";
import type { Channel } from "../domain/Channel.ts";
import type { SlackMessage } from "../domain/SlackMessage.ts";

export class SlackUnavailable extends Schema.TaggedError<SlackUnavailable>()(
  "SlackUnavailable",
  {
    /** Slack's status, or null if it did not answer. */
    status: Schema.NullOr(Schema.Number),
    /** How long Slack asked to be left alone (`Retry-After`), if it did. */
    retryAfterSeconds: Schema.NullOr(Schema.Number),
    reason: Schema.String,
  },
) {}

export class SlackRejected extends Schema.TaggedError<SlackRejected>()(
  "SlackRejected",
  {
    status: Schema.Number,
    /** What Slack said, cut short: its own error code, such as `no_service`. */
    reason: Schema.String,
  },
) {}

export class Slack extends Context.Service<
  Slack,
  {
    readonly post: (
      channel: Channel,
      message: SlackMessage,
    ) => Effect.Effect<void, SlackUnavailable | SlackRejected>;
  }
>()("@durablehooks/notices/application/Slack") {}
