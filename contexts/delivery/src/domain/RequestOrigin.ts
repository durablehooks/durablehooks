/** A sender posted to the ingest address, or Durablehooks generated a
 * test event. Origin does not say whether a signature was verified. */
import { Schema } from "effect";

export const RequestOrigin = Schema.Literals(["sender", "test"]);
export type RequestOrigin = typeof RequestOrigin.Type;
