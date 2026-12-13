/** The public capture URL is safe to share with a sender. Only the creator
 * receives the private reader token, once, on POST. */
import { Schema } from "effect";

export const path = "/v1/guest-inbox";
export const lifetimeSeconds = 3600;
export const maxRequests = 20;
export const maxBytes = 32768;
const opaque = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const Reader = opaque.pipe(Schema.brand("GuestReader"));
export const Address = opaque.pipe(Schema.brand("GuestAddress"));
export const Capture = Schema.Struct({
  at: Schema.Number,
  contentType: Schema.String,
  body: Schema.String,
});
export const History = Schema.Struct({
  expires: Schema.Number,
  requests: Schema.Array(Capture),
});
export const Inbox = Schema.Struct({ url: Schema.String, ...History.fields });
export const Created = Schema.Struct({ reader: Reader, ...Inbox.fields });
