/**
 * The port the notifier posts through: `post` a message to a channel, as
 * a new message or as a reply in a thread, and `update` one it posted.
 *
 * `post` answers where the message is (`SlackRef`), so a later notice can
 * reply under it or edit it. It answers `None` when the deployment has no
 * Slack: nothing was posted, and there is nothing to reply to. A reply
 * (`thread`) goes to the thread's own channel, whatever channel is named,
 * and `broadcast` shows it in the channel as well as in the thread.
 *
 * How a call can fail decides what becomes of the notice, so the two ways
 * are told apart here, and the adapter sorts each answer into one of them
 * (`adapters/slack`):
 *
 * - `SlackUnavailable`: Slack could not take it now (no answer, a timeout,
 *   a 429, a 5xx, or Slack's own word that it is limiting or failing). The
 *   notice is tried again later, by the queue.
 * - `SlackRejected`: Slack refused it and will refuse it again (a token
 *   revoked, the app not in the channel, a channel archived). It is
 *   logged and dropped, never tried for ever.
 *
 * Neither carries the app's token, nor the message: only what Slack's
 * answer said of itself.
 */
import { Context, type Effect, type Option, Schema } from "effect";
import type { Channel } from "../domain/Channel.ts";
import type { SlackMessage } from "../domain/SlackMessage.ts";
import type { SlackRef } from "../domain/SlackRef.ts";

export class SlackUnavailable extends Schema.TaggedError<SlackUnavailable>()(
  "SlackUnavailable",
  {
    /** Slack's HTTP status, or null if it did not answer. */
    status: Schema.NullOr(Schema.Number),
    /** How long Slack asked to be left alone (`Retry-After`), if it did. */
    retryAfterSeconds: Schema.NullOr(Schema.Number),
    /** Slack's error code (`ratelimited`), or what happened, in words. */
    reason: Schema.String,
  },
) {}

export class SlackRejected extends Schema.TaggedError<SlackRejected>()(
  "SlackRejected",
  {
    /** Slack's HTTP status: 200 when it said `ok: false` with a code. */
    status: Schema.Number,
    /** Slack's error code (`not_in_channel`), or its answer, cut short. */
    reason: Schema.String,
  },
) {}

/** How a message is posted, beyond its channel. */
export interface PostOptions {
  /** The thread to reply in; the reply goes to the thread's channel. */
  readonly thread?: SlackRef | undefined;
  /** A reply shown in the channel too (`reply_broadcast`). */
  readonly broadcast?: boolean | undefined;
}

export class Slack extends Context.Service<
  Slack,
  {
    readonly post: (
      channel: Channel,
      message: SlackMessage,
      options?: PostOptions,
    ) => Effect.Effect<
      Option.Option<SlackRef>,
      SlackUnavailable | SlackRejected
    >;
    /**
     * The Slack channel ID a channel is posted to now, or `None` with no
     * Slack: a thread kept in another (the setting changed since) is not
     * replied in.
     */
    readonly channelId: (channel: Channel) => Option.Option<string>;
    /** Replaces a message the app posted; with no Slack, does nothing. */
    readonly update: (
      ref: SlackRef,
      message: SlackMessage,
    ) => Effect.Effect<void, SlackUnavailable | SlackRejected>;
  }
>()("@durablehooks/notices/application/Slack") {}
