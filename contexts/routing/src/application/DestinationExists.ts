/**
 * Connecting refused because the destination named is there already and
 * points elsewhere: another URL, or another sender (`via`). Connecting adds
 * a destination or reuses one as it is, and never changes one, so a name
 * already taken is not quietly moved to another URL. Plain values only, as
 * it crosses from the environment's object.
 */
import { Schema } from "effect";

export class DestinationExists extends Schema.TaggedError<DestinationExists>()(
  "DestinationExists",
  {
    name: Schema.String,
    message: Schema.String,
  },
) {}
