/**
 * Applying a definition whole refused because it leaves out what was added
 * one at a time since a definition was last applied whole (`Added.ts`):
 * the routing in force is ahead of the file. Applying it would take those
 * away, so it is refused, and routing stays as it was, unless the caller
 * forces it.
 *
 * It says what the file lacks, as the routing in force has it, so a caller
 * can print the lines to add. Plain values only, as it crosses from the
 * environment's object.
 */
import { Schema } from "effect";

export class RoutingAhead extends Schema.TaggedError<RoutingAhead>()(
  "RoutingAhead",
  {
    /** The version of routing in force, which stays. */
    version: Schema.Int,
    sources: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ name: Schema.String, verify: Schema.String }),
      ),
    ),
    /** Each destination the definition lacks, as routing in force has it. */
    destinations: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        url: Schema.String,
        events: Schema.optional(Schema.Array(Schema.String)),
        via: Schema.Literals(["dispatch", "listen"]),
      }),
    ),
    /** Each connection the definition lacks. */
    connections: Schema.Array(
      Schema.Struct({ source: Schema.String, destination: Schema.String }),
    ),
    message: Schema.String,
  },
) {}
