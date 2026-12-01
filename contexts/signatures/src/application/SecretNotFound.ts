/**
 * The error for a secret that is not set: removing a source's secret when
 * it has none. Shared by the use case and by the API that answers with it.
 * Plain values only, as it crosses from the environment's object.
 */
import { Schema } from "effect";
import { SecretKind } from "../domain/SecretRecord.ts";

export class SecretNotFound extends Schema.TaggedError<SecretNotFound>()(
  "SecretNotFound",
  { kind: SecretKind, name: Schema.String },
) {}
