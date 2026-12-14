/** The public capture URL is safe to share with a sender. Only the creator
 * receives the private reader token, once, on POST. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";

export const path = "/v1/guest-inbox";
export const lifetimeSeconds = 3600;
export const maxRequests = 20;
export const maxBytes = 32768;
const opaque = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const Reader = opaque.pipe(Schema.brand("GuestReader"));
export const Address = opaque.pipe(Schema.brand("GuestAddress"));
export const pairPath = `${path}/pair` as const;
export const Pair = Schema.Struct({
  code: Schema.String.check(
    Schema.isPattern(/^[a-zA-Z0-9_-]{43}\.[a-zA-Z0-9_-]{43}$/),
  ),
});
export const claimPath = `${path}/claim` as const;
export const offer = "/inbox/claim";
export const Offer = Schema.Struct({
  url: Schema.String,
  address: Address,
  revision: Schema.optionalKey(Schema.Int),
  sendDraft: Schema.optionalKey(Schema.Boolean),
});
export const Claim = Schema.Struct({
  revision: Schema.optionalKey(Schema.Int),
  reader: Reader,
  address: Address,
  environmentId: EnvironmentId,
});
/** A fresh source for each kept URL so an existing inbox route cannot receive it by accident. */
export const sourceOf = (address: string) =>
  "inbox-" + address.slice(0, 16).toLowerCase();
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
