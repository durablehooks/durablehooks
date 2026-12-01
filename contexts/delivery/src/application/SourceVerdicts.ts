/**
 * The verdicts on each source's webhooks over a span of time, and when
 * each last failed: what the sources' rows show beside how a source
 * verifies (docs/signatures.md, "The API"). A read model, in its own
 * module, as `Activity` is.
 *
 * The counts are read from the counts kept beside the requests, in the
 * transaction that stores each, so they cost a few small rows whatever
 * the traffic. They begin with the migration that added them: a slot from
 * before has every request as not checked, which before verdicts it was.
 */
import { Schema } from "effect";
import { RequestId } from "../domain/RequestId.ts";

/** The newest request from a source that failed verification. */
export const LastFailure = Schema.Struct({
  requestId: RequestId,
  /** When it was received. */
  at: Schema.DateTimeUtc,
  /** Why: the failure reason's tag, as its verdict keeps it. */
  reason: Schema.String,
  /** Held (failed under `enforce`), or delivered anyway (`report`). */
  held: Schema.Boolean,
});
export type LastFailure = typeof LastFailure.Type;

export const SourceVerdictCounts = Schema.Struct({
  source: Schema.String,
  /** Every request stored from it in the span. */
  received: Schema.Int,
  verified: Schema.Int,
  /** Failed verification, held or delivered under `report`. */
  failed: Schema.Int,
  /** Of the failed, those held. */
  held: Schema.Int,
  /** Not checked: its source did not verify when they came. */
  unchecked: Schema.Int,
  /** Whenever it was, inside the span or before it; `null` if never. */
  lastFailure: Schema.NullOr(LastFailure),
});
export type SourceVerdictCounts = typeof SourceVerdictCounts.Type;

export class SourceVerdicts extends Schema.Class<SourceVerdicts>(
  "@durablehooks/delivery/SourceVerdicts",
)({
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * One per source asked about or counted in the span, by name. A request
   * whose path named no source is in none.
   */
  sources: Schema.Array(SourceVerdictCounts),
}) {}
