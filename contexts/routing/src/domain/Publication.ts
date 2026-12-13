/** An authenticated event. The publisher can select a recipient, never a URL or forwarding headers. */
import { Schema } from "effect";
import { Recipient, Topic } from "./Names.ts";

export const EventKey = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/),
);
export const Publication = Schema.Struct({
  recipient: Recipient,
  type: Topic,
  id: EventKey,
  data: Schema.Json,
});
export type Publication = typeof Publication.Type;

/** The dispatcher signs exactly the outgoing bytes the environment stores. */
export const bodyOf = ({ id, type, data }: Publication) =>
  JSON.stringify({ id, type, data });

export class EventConflict extends Schema.TaggedError<EventConflict>()(
  "EventConflict",
  {
    message: Schema.String,
  },
) {}
