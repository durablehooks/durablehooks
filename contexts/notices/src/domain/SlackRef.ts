/**
 * Where a posted message is: Slack's own ID of the channel it went to, and
 * the message's `ts`, which Slack names a message by within its channel.
 *
 * The Slack app's `chat.postMessage` answers both, and they are all it
 * takes to reply in the message's thread or to edit it (`chat.update`).
 * They are Slack's values, kept as Slack gave them: a `ts` looks like a
 * number but is compared as text.
 */
import { Schema } from "effect";

export class SlackRef extends Schema.Class<SlackRef>(
  "@durablehooks/notices/SlackRef",
)({
  /** The channel's ID, `C…` (or `G…` for an old private channel). */
  channel: Schema.NonEmptyString,
  /** The message's timestamp, as Slack wrote it: `1401383885.000061`. */
  ts: Schema.NonEmptyString,
}) {}
