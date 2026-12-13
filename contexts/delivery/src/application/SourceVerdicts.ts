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
import { Effect, Schema } from "effect";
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

/**
 * The most sources listed that routing does not name: only seen, because
 * a webhook came from them in the span. Anybody may post to any
 * well-formed source name, so the busiest are listed and the rest are
 * only counted (`unlisted`): every source listed costs two reads.
 */
export const seenSourcesCap = 50;

/**
 * The most held requests counted for a source. Past it a count says only
 * that there are more, as a count of deliveries does (`DeliveryCount`).
 */
export const heldCountCap = 100;

/**
 * How many of a source's requests are held now, up to `heldCountCap`:
 * "37", or with `more`, "100+". Unlike `held`, which counts what was held
 * when it arrived, a request checked again and released is not in it.
 */
export const HeldNow = Schema.Struct({
  count: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: heldCountCap }),
  ),
  /** Whether there are more than `count`: only ever with `count` at the cap. */
  more: Schema.Boolean,
});
export type HeldNow = typeof HeldNow.Type;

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
  /** Held now, whenever they arrived. */
  heldNow: HeldNow,
  /**
   * Of those held now, the sender's: not test events, which Durablehooks
   * made fail on purpose. Read only where any is held; absent from an
   * object before it was counted.
   */
  heldFromSender: Schema.optionalKey(HeldNow),
});
export type SourceVerdictCounts = typeof SourceVerdictCounts.Type;

export class SourceVerdicts extends Schema.Class<SourceVerdicts>(
  "@durablehooks/delivery/SourceVerdicts",
)({
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * One per source asked about, and per source counted in the span up to
   * `seenSourcesCap` of those not asked about, the busiest first; by name.
   * A request whose path named no source is in none.
   */
  sources: Schema.Array(SourceVerdictCounts),
  /** Sources counted in the span and not listed, past the cap. */
  unlisted: Schema.Int.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0)),
    Schema.withConstructorDefault(Effect.succeed(0)),
  ),
}) {}
