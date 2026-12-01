/**
 * What a pattern reads to say who sent a request: its headers, its query
 * and the exact bytes of its body.
 *
 * Headers are a record of lower-case names to values, as the delivery
 * context stores a request's (`ReceivedRequest.Headers`). This context may
 * not import that one, so it says the same shape for itself: a request
 * received and a request about to be sent are both read through it.
 */
import { Schema } from "effect";

/** Lower-case header names to their values. */
export type Headers = Readonly<Record<string, string>>;

export interface SignedRequest {
  readonly headers: Headers;
  /**
   * The query string, without its `?`. No pattern reads it yet; one that
   * signs the address (Twilio's) would.
   */
  readonly query?: string;
  /** The body as it arrived, byte for byte: what a signature covers. */
  readonly body: Uint8Array;
}

/** A header's name, as headers arrive: lower case. */
export const HeaderName = Schema.String.check(
  Schema.isPattern(/^[!#$%&'*+.^_`|~0-9a-z-]+$/, {
    expected: "a header name in lower case, such as stripe-signature",
  }),
);

/** The value of a header, by a name in any case. */
export const headerOf = (
  headers: Headers,
  name: string,
): string | undefined => {
  const lower = name.toLowerCase();
  return Object.hasOwn(headers, lower) ? headers[lower] : undefined;
};
