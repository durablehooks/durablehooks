/**
 * Routing refused because a destination's URL is not one this deployment
 * sends to (`DestinationAddress.refusedDestination`): on the hosted service,
 * an address on the machine that sends it, on a private network, or a name
 * the public internet does not have. The whole routing is refused, and the
 * routing in force stays as it was.
 *
 * It names the destination and the field, and says what is wrong without
 * saying where, so a caller can put `destinations.<name>.url: ` before it.
 * Plain values only, as it crosses from the environment's object.
 */
import { Schema } from "effect";
import { RefusalKind } from "../domain/RefusalKind.ts";

export class InvalidDestination extends Schema.TaggedError<InvalidDestination>()(
  "InvalidDestination",
  {
    destination: Schema.String,
    field: Schema.Literal("url"),
    // Connecting interactively has different remedies from applying a file.
    // A connection refusal can identify the problem without exposing the URL.
    kind: Schema.optionalKey(RefusalKind),
    message: Schema.String,
  },
) {}
