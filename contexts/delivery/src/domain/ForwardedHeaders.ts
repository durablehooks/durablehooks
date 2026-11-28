/**
 * The headers a delivery carries to its destination: the sender's own, minus
 * the ones that describe the connection it arrived on, plus ours.
 *
 * Signature headers pass through untouched, so a destination can still
 * verify a webhook against the body, which is forwarded byte for byte.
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

const droppedPrefixes = ["cf-", "x-forwarded-"];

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
