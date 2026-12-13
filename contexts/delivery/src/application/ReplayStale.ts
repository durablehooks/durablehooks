/**
 * The error for a replay whose caller said what it expected to replay
 * (`ReplayConditions.ts`), and found it changed: routing sends the source
 * somewhere else now, a delivery it showed has moved on (another attempt,
 * another replay, a settle), or a delivery replayed from its last attempt
 * alone would now go to another address than that attempt did. Nothing
 * was stored and nothing sent.
 *
 * The caller is to look again and ask again, deliberately: a dashboard
 * clears the question it asked and never sends again on its own. Its
 * fields are plain strings, as an error crossing from the environment's
 * object must be.
 */
import { Schema } from "effect";

/**
 * What changed: routing for the source, a delivery shown, or where a
 * delivery confirmed without a recipient shown would go (`address`): a
 * dashboard then shows where it goes and asks.
 */
export const StaleReason = Schema.Literals(["routing", "delivery", "address"]);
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
 * A delivery replayed from its last attempt, with no recipient shown,
 * would go to another address than that attempt did: its destination
 * kept its name and routing gave it a new URL.
 */
export const addressChanged = (destination: string): ReplayStale =>
  new ReplayStale({
    reason: "address",
    message: `Nothing was sent: ${destination} points to a different address than its last attempt. Review where it goes now, then replay again.`,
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
