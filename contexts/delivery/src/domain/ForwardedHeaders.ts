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
 *
 * A test event's deliveries say so (`x-durablehooks-test: true`): its body
 * was chosen by whoever sent it, and its provider signature is made with
 * the real secret, so a handler needs a way to refuse it or branch on it.
 * No other delivery carries the header, and a sender's is dropped with
 * every `x-durablehooks-*`.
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

/** Whether a header of the sender's is left out of what is forwarded. */
export const isDropped = (name: string): boolean =>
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
/** `true` on every delivery of a test event, absent on any other. */
export const testHeader = "x-durablehooks-test";

/** What a delivery is told of itself. */
export interface Identifiers {
  readonly requestId: RequestId;
  readonly deliveryId: DeliveryId;
  readonly attempt: number;
  /** Whether the request is a test event. */
  readonly test: boolean;
}

/** The headers we add of our own: the identifiers, and a test's mark. */
export const ourHeaders = (ids: Identifiers): Headers => ({
  [requestIdHeader]: ids.requestId,
  [deliveryIdHeader]: ids.deliveryId,
  [attemptHeader]: String(ids.attempt),
  ...(ids.test ? { [testHeader]: "true" } : {}),
});

export const forwardedHeaders = (
  received: Headers,
  ids: Identifiers,
): Headers => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(received)) {
    if (!isDropped(name)) {
      headers[name] = value;
    }
  }
  return { ...headers, ...ourHeaders(ids) };
};
