/**
 * The unit a plan is priced in: a billable delivery, one webhook sent to
 * one destination (docs/billing.md, "The unit"). The `billable` meter
 * counts it, beside the plain counts, by the rules here, so the object's
 * repositories and their tests agree on one rule.
 *
 * A body is counted in chunks of 64 KiB: one for the first, and one more
 * for each 64 KiB past it, so a large webhook costs what storing and
 * sending it costs. A webhook routing sends nowhere still counts once: it
 * was received and kept. Held webhooks (until released), test events,
 * retries and a replay that reopens a delivery count nothing; the callers
 * leave those out.
 */

/** The size of one chunk of a body, in bytes. */
export const chunkBytes = 65_536;

/** How many chunks a body of `bytes` is: never less than one. */
export const chunks = (bytes: number): number =>
  Math.max(1, Math.ceil(bytes / chunkBytes));

/**
 * What a webhook received, or released when checked again, counts: once
 * per delivery it is given, or once if it is given none, times its chunks.
 */
export const ofWebhook = (bytes: number, deliveries: number): number =>
  Math.max(1, deliveries) * chunks(bytes);

/**
 * What deliveries a replay creates for a webhook count, for destinations
 * routing has connected since: each its webhook's chunks.
 */
export const ofCreated = (bytes: number, deliveries: number): number =>
  deliveries * chunks(bytes);
