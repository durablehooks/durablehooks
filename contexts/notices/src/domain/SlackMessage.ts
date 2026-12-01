/**
 * A notice as it is posted: a message for a Slack channel.
 *
 * `text` is always there: it is what a notification shows, and what Slack
 * shows where it cannot draw the blocks. The blocks are the message as it
 * reads in the channel: a line of `mrkdwn`, then a quieter line of
 * details. Only these two kinds are modelled, the ones the wording uses;
 * the Slack adapter writes them in Slack's own JSON.
 *
 * Every piece of text in a message is already escaped for Slack (`&`, `<`
 * and `>`), so a name someone chose cannot mention a channel or make a
 * link: `Wording.ts` escapes what it was given.
 */
import { Schema } from "effect";

/** A paragraph of `mrkdwn`. */
export class Section extends Schema.TaggedClass<Section>()("Section", {
  text: Schema.String,
}) {}

/** Small, grey lines of `mrkdwn`, side by side: the details. */
export class Context extends Schema.TaggedClass<Context>()("Context", {
  elements: Schema.Array(Schema.String),
}) {}

export const Block = Schema.Union([Section, Context]);
export type Block = typeof Block.Type;

export class SlackMessage extends Schema.Class<SlackMessage>(
  "@durablehooks/notices/SlackMessage",
)({
  text: Schema.String,
  blocks: Schema.Array(Block),
}) {}
