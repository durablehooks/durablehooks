/**
 * The identifiers the find box takes. A request's leads to the request and
 * a delivery's to the request it was made for, so the box accepts either,
 * and says what it takes to anything else before asking the API.
 */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Schema } from "effect";

export const Identifier = Schema.Union([RequestId, DeliveryId]);
export type Identifier = typeof Identifier.Type;

const isIdentifier = Schema.is(Identifier);

export const isRequestId = Schema.is(RequestId);

/**
 * The identifier some text is, with the spaces a paste brings trimmed off,
 * or `undefined` when it is neither a request's nor a delivery's.
 */
export const read = (text: string): Identifier | undefined => {
  const id = text.trim();
  return isIdentifier(id) ? id : undefined;
};

/** What the box says to text that is not an identifier it takes. */
export const expected =
  "Paste a request's identifier (req_…) or a delivery's (dlv_…).";

/** What the box says when the identifier names nothing in the environment. */
export const missing = (id: Identifier): string =>
  `No ${isRequestId(id) ? "request" : "delivery"} with that identifier in this environment.`;
