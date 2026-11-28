/**
 * An attempt is one try at sending a delivery to its destination, and what
 * came of it. Attempts are facts: once recorded, one never changes.
 */
import { Schema } from "effect";
import { AttemptId } from "./AttemptId.ts";
import { DeliveryId } from "./DeliveryId.ts";

/**
 * How much of a destination's response body an attempt keeps: enough to read
 * an error message, without storing whatever a destination chooses to send.
 */
export const maxResponseExcerptBytes = 4096;

/** How long something took, in whole milliseconds: never less than none. */
export const DurationMillis = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/** A status a server can answer with: 100 to 599. */
export const ResponseStatus = Schema.Int.check(
  Schema.isBetween({ minimum: 100, maximum: 599 }),
);

/** The destination answered. Any status counts, including errors. */
export class Responded extends Schema.TaggedClass<Responded>()("Responded", {
  status: ResponseStatus,
  contentType: Schema.NullOr(Schema.String),
  /** The first bytes of the response body, up to the excerpt limit. */
  bodyExcerpt: Schema.Uint8Array,
}) {}

/** No answer could be had: refused, unresolvable, or cut off. */
export class Unreachable extends Schema.TaggedClass<Unreachable>()(
  "Unreachable",
  {
    reason: Schema.String,
  },
) {}

/** The destination did not answer in time. */
export class TimedOut extends Schema.TaggedClass<TimedOut>()("TimedOut", {
  afterMillis: DurationMillis,
}) {}

export const AttemptOutcome = Schema.Union([Responded, Unreachable, TimedOut]);
export type AttemptOutcome = typeof AttemptOutcome.Type;

/** Which of the three an outcome is, for a row that keeps only that. */
export const OutcomeKind = Schema.Literals([
  "Responded",
  "Unreachable",
  "TimedOut",
]);
export type OutcomeKind = typeof OutcomeKind.Type;

/** A delivery is made when the destination answers with a 2xx status. */
export const succeeded = (outcome: AttemptOutcome): boolean =>
  outcome._tag === "Responded" && outcome.status >= 200 && outcome.status < 300;

/** The status the destination answered with, when it answered. */
export const responseStatus = (outcome: AttemptOutcome): number | null =>
  outcome._tag === "Responded" ? outcome.status : null;

export class Attempt extends Schema.Class<Attempt>(
  "@durablehooks/delivery/Attempt",
)({
  id: AttemptId,
  deliveryId: DeliveryId,
  /** 1 for a delivery's first attempt, 2 for its second, and so on. */
  number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /**
   * Where it was sent: the delivery's URL when it was made. `null` for
   * attempts recorded before this was kept.
   */
  url: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtc,
  durationMillis: DurationMillis,
  outcome: AttemptOutcome,
}) {}
