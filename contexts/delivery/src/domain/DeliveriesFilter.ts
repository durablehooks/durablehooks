/**
 * Which requests a list is narrowed to by what became of their deliveries:
 * those with a delivery that failed, those with one still pending, or those
 * with none, which routing sent nowhere and no replay has since sent
 * anywhere. A held request (failed verification under `enforce`) has none
 * too, so it is among them: narrow by `verification` as well to tell the
 * two apart. Its own module because the API, the dashboard and
 * `dh` all name it, and none of them should load a use case to do so.
 */
import { Schema } from "effect";

export const DeliveriesFilter = Schema.Literals(["failed", "pending", "none"]);
export type DeliveriesFilter = typeof DeliveriesFilter.Type;
