/** Creating a provider source cannot replace another source or its verification. */
import { Schema } from "effect";
export class SourceExists extends Schema.TaggedError<SourceExists>()(
  "SourceExists",
  {
    message: Schema.String,
  },
) {}
