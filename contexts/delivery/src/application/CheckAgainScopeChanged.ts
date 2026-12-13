/**
 * The error for a bulk check again whose scope no longer holds: a request
 * it would release would go to destinations other than those the person
 * confirmed (`CheckAgainQuery.expect`), because routing changed after they
 * reviewed it. Nothing of the batch is written, so nothing is sent that
 * was not confirmed; the person reviews again. Shared by the use case
 * that refuses and by the API that answers with it (409).
 */
import { Schema } from "effect";

export class CheckAgainScopeChanged extends Schema.TaggedError<CheckAgainScopeChanged>()(
  "CheckAgainScopeChanged",
  {
    /** The source of the first request that would have gone elsewhere. */
    source: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** The refusal, said as what happened and what to do. */
export const scopeChanged = (source: string | null): CheckAgainScopeChanged =>
  new CheckAgainScopeChanged({
    source,
    message:
      "Where these webhooks go changed after you reviewed them. Nothing more was sent. Review them again.",
  });
