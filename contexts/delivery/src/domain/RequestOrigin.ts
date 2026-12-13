/** A sender posted to the ingest address, or Durablehooks generated a
 * test event. Origin does not say whether a signature was verified. */
import { Schema } from "effect";

/** Incoming includes generated tests. The two narrower legacy origins
 * remain available for test-only and sender-only views. */
export const Direction = Schema.Literals(["incoming", "outgoing"]);
export type Direction = typeof Direction.Type;
export const RequestOrigin = Schema.Literals([
  "sender",
  "test",
  ...Direction.literals,
]);
export type RequestOrigin = typeof RequestOrigin.Type;
