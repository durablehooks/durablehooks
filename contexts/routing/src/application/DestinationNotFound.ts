/**
 * The error for a destination the routing in force does not have: a
 * destination's signing secret is revealed or rolled only for one routing
 * names now. Shared by the environment's object, which checks, and by the
 * API that answers with it. Plain values only, as it crosses from the
 * object.
 */
import { Schema } from "effect";

export class DestinationNotFound extends Schema.TaggedError<DestinationNotFound>()(
  "DestinationNotFound",
  { name: Schema.String },
) {}
