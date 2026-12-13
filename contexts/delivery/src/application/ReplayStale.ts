/**
 * The error for a replay whose caller said what it expected to replay
 * (`ReplayConditions.ts`), and found it changed: routing sends the source
 * somewhere else now, or a delivery it showed has moved on (another
 * attempt, another replay, a settle). Nothing was stored and nothing sent.
 *
 * The caller is to look again and ask again, deliberately: a dashboard
 * clears the question it asked and never sends again on its own. Its
 * fields are plain strings, as an error crossing from the environment's
 * object must be.
 */
import { Schema } from "effect";

/** What changed: routing for the source, or a delivery shown. */
export const StaleReason = Schema.Literals(["routing", "delivery"]);
export type StaleReason = typeof StaleReason.Type;

export class ReplayStale extends Schema.TaggedError<ReplayStale>()(
  "ReplayStale",
  {
    reason: StaleReason,
    message: Schema.String,
  },
) {}

/** Routing for the request's source is not the routing the caller saw. */
export const routingChanged = (): ReplayStale =>
  new ReplayStale({
    reason: "routing",
    message:
      "Nothing was sent: routing changed since you looked. Review where it goes now, then replay again.",
  });

/** A delivery the caller saw has changed since. */
export const deliveryChanged = (destination: string): ReplayStale =>
  new ReplayStale({
    reason: "delivery",
    message: `Nothing was sent: the delivery to ${destination} changed since you looked. Review it, then replay again.`,
  });

/**
 * A delivery changed between the replay's read and its write: another
 * call came between them. Never expected while the object runs one call
 * at a time, but the write refuses it rather than overwrite it.
 */
export const changedMeanwhile = (): ReplayStale =>
  new ReplayStale({
    reason: "delivery",
    message:
      "Nothing was sent: a delivery changed while it was being replayed. Review it, then replay again.",
  });
