/**
 * A fault a test event is sent with (`dh trigger --fault`, the dashboard's
 * **Send test event**): a way of making it fail its check on purpose, so a
 * person sees what that failure looks like, and what their alerting does
 * with it, with nothing set up at the provider.
 *
 * - `tampered`: signed, then its body changed, as a proxy that rewrites
 *   a body would. Under a token or basic authentication nothing covers the
 *   body, so it passes: what those schemes can and cannot see.
 * - `stale`: signed twice the source's tolerance before it is sent (ten
 *   minutes for Stripe's five). Only a scheme that signs a time has one.
 * - `unsigned`: sent with no signature at all.
 * - `wrong-secret`: signed with a random secret, not the source's.
 */
import { Schema } from "effect";

export const Fault = Schema.Literals([
  "tampered",
  "stale",
  "unsigned",
  "wrong-secret",
]);
export type Fault = typeof Fault.Type;

/** How far before it is sent a `stale` event is signed, in tolerances. */
export const staleTolerances = 2;
