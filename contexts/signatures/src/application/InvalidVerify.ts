/**
 * Routing refused because a source's `verify` is not one the registry
 * accepts (`Presets.Verify`): a preset no one has, a pattern's settings
 * that do not fit it. The whole routing is refused, and the routing in
 * force stays as it was.
 *
 * It names the source, and says what is wrong in the Schema's words. A
 * `verify` holds no secret, so nothing it quotes is one. Plain values
 * only, as it crosses from the environment's object.
 */
import { Schema } from "effect";

export class InvalidVerify extends Schema.TaggedError<InvalidVerify>()(
  "InvalidVerify",
  {
    source: Schema.String,
    message: Schema.String,
  },
) {}
