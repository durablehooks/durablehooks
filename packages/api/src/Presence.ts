/**
 * Who is listening to an environment through the relay, as the API serves
 * it (`GET /v1/environments/<id>/presence`) and `dh listener` prints it.
 *
 * It is here, and not in the delivery context beside the rules that decide
 * it (`Listener.ts`), because it names the principal that connected, which
 * is tenancy's: a context imports no other, so the place that joins them
 * is the contract.
 */
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { MachineName } from "@durablehooks/delivery/domain/MachineName";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import { Schema } from "effect";

/** The listener of an environment, as its object knows it. */
export class Listening extends Schema.Class<Listening>(
  "@durablehooks/api/Listening",
)({
  listener: ListenerId,
  machine: MachineName,
  /** Who connected: the record of who is listening. */
  principal: Principal,
  connectedAt: Schema.DateTimeUtc,
  /** The later of when it connected and when it last pinged. */
  heardAt: Schema.DateTimeUtc,
  /** Heard from within `Listener.onlineWithinSeconds`. */
  online: Schema.Boolean,
}) {}

/** Who is listening to an environment: one listener, or nobody. */
export class Presence extends Schema.Class<Presence>(
  "@durablehooks/api/Presence",
)({
  listening: Schema.NullOr(Listening),
}) {}
