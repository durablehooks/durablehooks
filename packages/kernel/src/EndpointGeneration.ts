/** The routing version that first installed this incarnation of a subscriber.
 * The environment and destination name scope the generation. Absence is the
 * original, pre-migration identity, also used by ordinary forwarding routes. */
import { Schema } from "effect";

export const EndpointGeneration = Schema.Int.check(
  Schema.isGreaterThan(0),
).pipe(Schema.brand("EndpointGeneration"));
export type EndpointGeneration = typeof EndpointGeneration.Type;
