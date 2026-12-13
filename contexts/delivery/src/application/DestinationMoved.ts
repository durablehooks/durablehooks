/**
 * The error for a replay by hand whose delivery would not go where routing
 * points its destination now, so would go somewhere nobody reviewed.
 *
 * Who sends a delivery (`via`) is fixed when it is made, and an attempt
 * goes to its destination's URL only while routing still has that
 * destination with the same sender (`Deliveries.retarget`,
 * docs/definition.md, "Where an attempt goes"). Once routing removes the
 * destination, or moves it to the other sender (`dh listen` to direct, or
 * back), the delivery keeps the address it had. An automatic retry still
 * goes there, as before. A replay is asked for by a person looking at
 * routing as it is now, so it is refused instead of reaching that old
 * address: a direct delivery would reach the URL routing dropped, and a
 * machine's would wait for a `dh listen` routing no longer expects.
 *
 * Nothing was stored and nothing sent. The message says what to change
 * to replay it, and never the address: a URL's path or query may carry a
 * token. Its fields are plain, as an error crossing from the environment's
 * object must be.
 */
import { Schema } from "effect";
import { DeliveryVia } from "../domain/Delivery.ts";

/**
 * Why a delivery's replay would not follow routing: routing no longer has
 * its destination (`removed`), or has the other sender take it (`moved`).
 */
export const MovedReason = Schema.Literals(["removed", "moved"]);
export type MovedReason = typeof MovedReason.Type;

export class DestinationMoved extends Schema.TaggedError<DestinationMoved>()(
  "DestinationMoved",
  {
    destination: Schema.String,
    reason: MovedReason,
    /** Who sends the delivery: fixed when it was made. */
    via: DeliveryVia,
    message: Schema.String,
  },
) {}

/**
 * Why, and what to change to replay it, as a person is told it after
 * "Not replayed:" or "Would not replay:".
 */
export const movedReason = (
  destination: string,
  reason: MovedReason,
  via: DeliveryVia,
): string => {
  if (reason === "removed") {
    return `${destination} is no longer in routing, so the delivery to it would go to its old address. Add ${destination} back to routing to replay it.`;
  }
  return via === "dispatch"
    ? `${destination} now goes through dh listen, but the delivery to it was sent directly and would go to its old address. Switch ${destination} back to direct delivery to replay it, or send a new event.`
    : `${destination} is now sent directly, but the delivery to it goes through dh listen and would wait for a machine. Switch ${destination} back to dh listen to replay it, or send a new event.`;
};

/** The refusal of a replay whose delivery would not follow routing. */
export const refuseMoved = (
  destination: string,
  reason: MovedReason,
  via: DeliveryVia,
): DestinationMoved =>
  new DestinationMoved({
    destination,
    reason,
    via,
    message: `Not replayed: ${movedReason(destination, reason, via)}`,
  });
