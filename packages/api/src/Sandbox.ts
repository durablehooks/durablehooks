/** A test workspace can sign edited JSON but only deliver it to internal receivers. */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Option, Schema } from "effect";
import { Address, path as inbox } from "./GuestInbox.ts";

export const path = `${inbox}/sandbox` as const;
export const actions = [
  "status",
  "configure",
  "receive",
  "tamper",
  "send",
  "replay",
  "protect",
  "unprotect",
  "reset",
] as const;
export const Action = Schema.Literals(actions);
export type Action = typeof Action.Type;
export const limit = 25;
export const maxChanges = 100;
export const Provider = Schema.Literals([
  "stripe",
  "github",
  "shopify",
  "polar",
]);
export const Route = Schema.Literals(["both", "billing", "analytics"]);
export const Topic = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/),
);
const payload = Schema.String.check(
  Schema.isMaxLength(8192),
  Schema.makeFilter(
    (text) =>
      Option.isSome(
        Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text),
      ) || "Use valid JSON",
  ),
);
export const Config = Schema.Struct({
  provider: Provider,
  event: Topic,
  body: payload,
  route: Route,
  outgoing: payload,
});
export type Config = typeof Config.Type;
export const defaults: Config = {
  provider: "polar",
  event: "subscription.active",
  body: '{"type":"subscription.active","data":{"id":"sub_test","status":"active"}}',
  route: "both",
  outgoing: '{"amount":1500,"currency":"usd"}',
};
export const Saved = Schema.Struct({
  address: Address,
  config: Config,
  protected: Schema.Boolean,
  sendDraft: Schema.Boolean,
});
export type Saved = typeof Saved.Type;

export const Attempt = Schema.Struct({
  id: DeliveryId,
  event: Topic,
  source: Schema.String,
  app: Schema.Literals(["Billing", "Analytics", "Subscriber"]),
  status: Schema.Literals([204, 503]),
  outcome: Schema.Literals([
    "Unavailable",
    "Access granted",
    "Duplicate ignored",
    "Recorded",
    "Received",
  ]),
});
export const State = Schema.Struct({
  config: Config,
  expires: Schema.Number,
  revision: Schema.Int,
  receive: Schema.Int,
  send: Schema.Int,
  protected: Schema.Boolean,
  grants: Schema.Int,
  verified: Schema.Int,
  held: Schema.Int,
  last: Schema.NullOr(Action),
  attempts: Schema.Array(Attempt),
});
export type State = typeof State.Type;
export const initial = (expires: number): State => ({
  config: defaults,
  expires,
  revision: 0,
  receive: 0,
  send: 0,
  protected: true,
  grants: 0,
  verified: 0,
  held: 0,
  last: null,
  attempts: [],
});
export const latestBilling = (s: State) =>
  [...s.attempts].reverse().find((a) => a.app === "Billing");
export const next = (s: State): Action => {
  if (s.revision >= maxChanges || (s.send >= limit && s.receive >= limit))
    return "status";
  if (s.send >= limit) return "receive";
  if (s.receive >= limit) return "send";
  const billing = latestBilling(s);
  if (!billing) return "receive";
  if (
    !s.protected &&
    billing.outcome === "Access granted" &&
    s.attempts.filter((a) => a.id === billing.id && a.status === 204).length > 1
  )
    return "protect";
  if (billing.outcome !== "Duplicate ignored") return "replay";
  if (!s.held) return "tamper";
  return s.attempts.some((a) => a.app === "Subscriber") ? "reset" : "send";
};
