/**
 * The headers a delivery forwards to its destination: the sender's own,
 * minus the ones that describe the connection it arrived on and any that
 * claim to be ours (`x-durablehooks-*`, which only we set), plus our
 * identifiers.
 *
 * A sender's signature headers are forwarded as they arrived, and the
 * body byte for byte. They are not all a delivery carries: as it is
 * handed out, the signing headers are set over these (`DeliverySigning`,
 * docs/signatures.md, "What a delivery carries"): ours under
 * `webhook-*`, a provider's made fresh for a request that was verified,
 * and `x-durablehooks-verified`. A provider's header is otherwise still
 * the one the sender sent.
 */
import type { DeliveryId } from "./DeliveryId.ts";
import type { Headers } from "./ReceivedRequest.ts";
import type { RequestId } from "./RequestId.ts";

/**
 * Headers that belong to one hop, or that say where the request came in.
 * Forwarding them would misdescribe the new request.
 */
const dropped = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-real-ip",
]);

/**
 * `x-durablehooks-` is ours: a sender's own would pass for what we say,
 * such as `x-durablehooks-verified` on a request nobody checked.
 */
const droppedPrefixes = ["cf-", "x-forwarded-", "x-durablehooks-"];

const isDropped = (name: string): boolean =>
  dropped.has(name) ||
  droppedPrefixes.some((prefix) => name.startsWith(prefix));

export const requestIdHeader = "x-durablehooks-request-id";
export const deliveryIdHeader = "x-durablehooks-delivery-id";
/**
 * The number of the attempt being made: 1 for the first, 2 for the first
 * retry. A destination can tell a retry from a repeat of the same attempt
 * (which delivery at least once allows) by it.
 */
export const attemptHeader = "x-durablehooks-attempt";

export const forwardedHeaders = (
  received: Headers,
  ids: {
    readonly requestId: RequestId;
    readonly deliveryId: DeliveryId;
    readonly attempt: number;
  },
): Headers => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(received)) {
    if (!isDropped(name)) {
      headers[name] = value;
    }
  }
  headers[requestIdHeader] = ids.requestId;
  headers[deliveryIdHeader] = ids.deliveryId;
  headers[attemptHeader] = String(ids.attempt);
  return headers;
};
