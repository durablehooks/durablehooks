/**
 * The spike's relay object: its contract, declared the way the product's
 * `Environment` is (`apps/environment/src/Environment.ts`), so the spike
 * answers whether that shape can also carry a hibernatable socket.
 *
 * It is one class with typed RPC methods, which the edge Worker calls, and
 * the runtime's own handlers (`fetch`, `alarm`, `webSocketMessage`,
 * `webSocketClose`, `webSocketError`), which only the runtime calls. The RPC
 * interface names the calls and nothing else: the stub Alchemy builds for a
 * contract is `RelayRpc & { fetch }`, so a `fetch` declared here as well
 * would be two signatures for one name. The handlers are extra members of
 * what `RelayObjectLive` returns; `make` checks the returned object only
 * against `RelayRpc`.
 *
 * Values cross the boundary as the JSON form of their Schema, as they do for
 * `Environment`, except a body, which is bytes and crosses as bytes.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy";
import { type Effect, Schema } from "effect";
import { DeliveryId, DeliveryStatus, ListenerId } from "./Protocol.ts";

/** The header the edge Worker sets with who it let in. */
export const principalHeader = "x-relay-principal";

/** What `receive` is given: one webhook, already routed to `url`. */
export const Incoming = Schema.Struct({
  url: Schema.String,
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.Uint8Array,
});
export type Incoming = typeof Incoming.Type;

/** What a listener's socket carries across eviction. */
export const ListenerAttachment = Schema.Struct({
  listener: ListenerId,
  machine: Schema.String,
  /** Set by the edge Worker in a header of its own; never by the machine. */
  principal: Schema.String,
  connectedAt: Schema.Number,
});
export type ListenerAttachment = typeof ListenerAttachment.Type;

export const Presence = Schema.Struct({
  boots: Schema.Int,
  now: Schema.Number,
  listeners: Schema.Array(
    Schema.Struct({
      attachment: Schema.NullOr(ListenerAttachment),
      tags: Schema.Array(Schema.String),
      readyState: Schema.Int,
      /** `getWebSocketAutoResponseTimestamp`, in epoch milliseconds. */
      lastPing: Schema.NullOr(Schema.Number),
      heardFrom: Schema.Number,
      online: Schema.Boolean,
    }),
  ),
});
export type Presence = typeof Presence.Type;

export const Stats = Schema.Struct({
  boots: Schema.Int,
  codeVersion: Schema.String,
  /** Lost on eviction, on purpose. */
  memory: Schema.Struct({
    marker: Schema.NullOr(Schema.String),
    bootedAt: Schema.Number,
    messagesSinceBoot: Schema.Int,
  }),
  autoResponse: Schema.Boolean,
  /** Pings that reached `webSocketMessage` instead of the auto-response. */
  pingsInHandler: Schema.Int,
  alarm: Schema.NullOr(Schema.Number),
  deliveries: Schema.Array(
    Schema.Struct({
      id: DeliveryId,
      seq: Schema.Int,
      status: DeliveryStatus,
      attempts: Schema.Int,
      ignoredOutcomes: Schema.Int,
      lastOutcome: Schema.NullOr(Schema.String),
      bodyBytes: Schema.Int,
    }),
  ),
  events: Schema.Array(
    Schema.Struct({
      seq: Schema.Int,
      at: Schema.Number,
      boots: Schema.Int,
      kind: Schema.String,
      detail: Schema.String,
    }),
  ),
});
export type Stats = typeof Stats.Type;

export const PresenceWire = Schema.toCodecJson(Presence);
export const StatsWire = Schema.toCodecJson(Stats);

export interface RelayRpc {
  /** Stores a pending delivery and nudges the listener, if there is one. */
  readonly receive: (
    input: Incoming,
  ) => Effect.Effect<{ readonly deliveryId: string }, never, RuntimeContext>;
  /** Who is listening, worked out from the runtime only. */
  readonly presence: () => Effect.Effect<
    (typeof PresenceWire)["Encoded"],
    never,
    RuntimeContext
  >;
  readonly stats: () => Effect.Effect<
    (typeof StatsWire)["Encoded"],
    never,
    RuntimeContext
  >;
  /** Puts a value in memory, to see whether it outlives the next wake. */
  readonly remember: (
    marker: string,
  ) => Effect.Effect<number, never, RuntimeContext>;
  /** Closes every listener socket from the object's side. */
  readonly closeListeners: (
    code: number,
    reason: string,
  ) => Effect.Effect<number, never, RuntimeContext>;
  /** Sets the object's alarm this many milliseconds out. */
  readonly alarmIn: (
    millis: number,
  ) => Effect.Effect<number, never, RuntimeContext>;
  /** Turns the `ping`/`pong` auto-response on or off. */
  readonly setAutoResponse: (
    enabled: boolean,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
}

export class RelayObject extends Cloudflare.DurableObject<
  RelayObject,
  RelayRpc
>()("RelayObject") {}
