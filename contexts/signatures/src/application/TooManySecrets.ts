/**
 * A roll refused: keeping the current secret beside a new one would leave
 * more accepted at once than `Rolling.maxInForce`. Rolling without keeping
 * the current one, or after the earliest previous one ends (`freeAt`,
 * ISO 8601), is not refused.
 *
 * Plain values only, as it crosses from the environment's object.
 */
import { Schema } from "effect";
import { SecretKind } from "../domain/SecretRecord.ts";

export class TooManySecrets extends Schema.TaggedError<TooManySecrets>()(
  "TooManySecrets",
  {
    kind: SecretKind,
    name: Schema.String,
    max: Schema.Int,
    /** When the earliest previous secret ends, as ISO 8601. */
    freeAt: Schema.String,
  },
) {}
