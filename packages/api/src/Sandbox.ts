/** Fixed exercises shared by the guest API, terminal and private inbox.
 * No action accepts a URL, key, arbitrary body or tenant identifier. */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Schema } from "effect";
import { path as inbox } from "./GuestInbox.ts";

export const path = `${inbox}/sandbox` as const;
export const actions = [
  "status",
  "receive",
  "tamper",
  "send",
  "restore",
  "break",
  "replay",
  "protect",
  "unprotect",
  "reset",
] as const;
export const Action = Schema.Literals(actions);
export type Action = typeof Action.Type;
export const limit = 25;
export const maxChanges = 100;
export const Attempt = Schema.Struct({
  id: DeliveryId,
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
  expires: Schema.Number,
  revision: Schema.Int,
  receive: Schema.Int,
  send: Schema.Int,
  online: Schema.Boolean,
  protected: Schema.Boolean,
  grants: Schema.Int,
  verified: Schema.Int,
  held: Schema.Int,
  last: Schema.NullOr(Action),
  attempts: Schema.Array(Attempt),
});
export type State = typeof State.Type;
export const initial = (expires: number): State => ({
  expires,
  revision: 0,
  receive: 0,
  send: 0,
  online: false,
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
  if (!s.online) return "restore";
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
