/**
 * The service's retry schedule, as its documentation states it: the waits
 * before each retry, and how much longer each may be.
 *
 * Acme is told the waits (`ACME_RETRY_SECONDS`) rather than reading them
 * from the service, which does not publish them: a customer knows them from
 * the docs ("Deliveries", "Retries"), and so does Acme. A stack under test
 * replaces them (`DURABLEHOOKS_RETRY_SECONDS=1,1`), and Acme pointed at it
 * is given the same. The waits an event was sent under are stored with its
 * expectation, so changing them later never rewrites an old event.
 */
import { Schema, SchemaGetter } from "effect";

/** "30 seconds, 2 minutes, 10 minutes, ... 8 hours": ten attempts in a day. */
export const documentedSeconds: ReadonlyArray<number> = [
  30, 120, 600, 1800, 3600, 7200, 14_400, 28_800, 28_800,
];

/** "Each wait is a little longer than the table says, by up to a tenth." */
export const maxJitter = 0.1;

/** One wait as the setting writes it: whole seconds, at least 1. */
const WaitSeconds = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);

/**
 * Waits as the setting writes them, whole seconds separated by commas
 * (`30,120,600`), as the service's own setting is written. Empty is a
 * schedule with no retries.
 */
export const WaitsFromString = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(WaitSeconds), {
    decode: SchemaGetter.transform((text: string) =>
      text
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== ""),
    ),
    encode: SchemaGetter.transform((parts: ReadonlyArray<string>) =>
      parts.join(","),
    ),
  }),
);
