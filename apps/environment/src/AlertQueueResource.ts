/**
 * The queue an environment hands its alerts off on, and the form an alert
 * takes on it: a tenant's alerts (an issue opened, resolved, a test),
 * which the alerter Worker takes off and sends by mail or to a webhook.
 * Never the notices queue: notices are for whoever runs the service, and
 * alerts for the tenant whose environment it is.
 *
 * A message is one alert by one channel, as its JSON form
 * (`AlertQueueMessage`), as every value that leaves the object is. It
 * carries identifiers, a destination's name, a kind and counts: never a
 * webhook's address, which the alerter asks the object for at send time,
 * nor a member's, which it reads from the directory.
 *
 * In the EU, as the stack's other queues are (`Jurisdiction.ts`). It has
 * no dead-letter queue: an alert that runs out of tries is logged by the
 * alerter and dropped, as a notice is. An alert is news for an hour, not
 * worth keeping.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlertMessage } from "@durablehooks/alerts/domain/Alert";
import { Schema } from "effect";
import { jurisdiction } from "./Jurisdiction.ts";

export const AlertQueue = Cloudflare.Queues.Queue("AlertsEu", {
  jurisdiction,
});

/** An alert as a message carries it: its JSON form. */
export const AlertQueueMessage = Schema.toCodecJson(AlertMessage);
