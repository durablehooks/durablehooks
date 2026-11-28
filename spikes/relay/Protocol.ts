/**
 * The relay's wire protocol, as `docs/relay.md` section 1 draws it, for the
 * spike only. The product will put these in `packages/api/src/Relay.ts`; the
 * spike mirrors them here with small stand-ins for `DispatchJob`,
 * `DeliveryId` and `AttemptOutcome`, because it imports nothing of
 * Durablehooks.
 *
 * A frame is one text message holding the JSON form of one member of `Down`
 * or `Up`. The heartbeat is the two literal texts `ping` and `pong`, which
 * are not JSON: Cloudflare answers `ping` for the object, without waking it,
 * only when the message matches exactly.
 */
import { Schema } from "effect";

/** `lsn_` and some letters: made once by a listener, kept across reconnects. */
export const ListenerId = Schema.String.check(
  Schema.isPattern(/^lsn_[0-9A-Za-z]{4,40}$/),
).pipe(Schema.brand("ListenerId"));
export type ListenerId = typeof ListenerId.Type;

/** A label for people, at most 64 characters. Never an identity. */
export const MachineName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);

/** Stand-in for the product's `DeliveryId`. */
export const DeliveryId = Schema.String.check(
  Schema.isPattern(/^dlv_[0-9a-z]+$/),
).pipe(Schema.brand("DeliveryId"));
export type DeliveryId = typeof DeliveryId.Type;

/** Stand-in for the product's `DispatchJob`: the request to make. */
export class DispatchJob extends Schema.Class<DispatchJob>("DispatchJob")({
  deliveryId: DeliveryId,
  url: Schema.String,
  timeoutSeconds: Schema.Int,
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.Uint8Array,
}) {}

// Stand-ins for the product's `AttemptOutcome`.
export class Responded extends Schema.TaggedClass<Responded>()("Responded", {
  status: Schema.Int,
}) {}
export class Unreachable extends Schema.TaggedClass<Unreachable>()(
  "Unreachable",
  { reason: Schema.String },
) {}
export class TimedOut extends Schema.TaggedClass<TimedOut>()("TimedOut", {
  afterMillis: Schema.Int,
}) {}
export const AttemptOutcome = Schema.Union([Responded, Unreachable, TimedOut]);
export type AttemptOutcome = typeof AttemptOutcome.Type;

export const DeliveryStatus = Schema.Literals([
  "pending",
  "delivered",
  "failed",
]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

/** The query of the upgrade request. */
export const Connect = Schema.Struct({
  protocol: Schema.Literal("1"),
  listener: ListenerId,
  machine: MachineName,
});
export type Connect = typeof Connect.Type;

// From the object to the machine.

/** The first frame on every socket. */
export class Welcome extends Schema.TaggedClass<Welcome>()("Welcome", {
  heartbeatSeconds: Schema.Int,
  reconnectWithinSeconds: Schema.Int,
  /** Spike only: how many times the object has started, to watch eviction. */
  boots: Schema.Int,
}) {}

/** There may be a delivery to take. A nudge: it names none. */
export class Waiting extends Schema.TaggedClass<Waiting>()("Waiting", {
  /** Spike only: what sent the nudge (`receive`, `alarm`). */
  cause: Schema.String,
  boots: Schema.Int,
}) {}

/** The answer to `Take` when there is a delivery. */
export class Job extends Schema.TaggedClass<Job>()("Job", {
  job: DispatchJob,
}) {}

/** The answer to `Take` when there is none. */
export class Nothing extends Schema.TaggedClass<Nothing>()("Nothing", {}) {}

/** The answer to `Outcome`: the attempt is recorded (or was already). */
export class Settled extends Schema.TaggedClass<Settled>()("Settled", {
  deliveryId: DeliveryId,
  status: DeliveryStatus,
}) {}

/** Another machine is the listener now. The socket closes after this. */
export class Superseded extends Schema.TaggedClass<Superseded>()("Superseded", {
  machine: MachineName,
}) {}

export const Down = Schema.Union([
  Welcome,
  Waiting,
  Job,
  Nothing,
  Settled,
  Superseded,
]);
export type Down = typeof Down.Type;

// From the machine to the object.

/** Give me the oldest delivery that is waiting for a machine. */
export class Take extends Schema.TaggedClass<Take>()("Take", {}) {}

/** What came of sending a job. */
export class Outcome extends Schema.TaggedClass<Outcome>()("Outcome", {
  deliveryId: DeliveryId,
  durationMillis: Schema.Int,
  outcome: AttemptOutcome,
}) {}

export const Up = Schema.Union([Take, Outcome]);
export type Up = typeof Up.Type;

/** A frame as text: the JSON form of its Schema. */
export const DownFrame = Schema.fromJsonString(Schema.toCodecJson(Down));
export const UpFrame = Schema.fromJsonString(Schema.toCodecJson(Up));

/** The heartbeat, answered by the runtime for the object. */
export const ping = "ping";
export const pong = "pong";

/** Close codes the relay gives meaning to. */
export const CloseCode = {
  /** Another listener took over, after `Superseded`. Stop. */
  superseded: 4001,
  /** The protocol version is not spoken. Stop. */
  unsupported: 4002,
  /** The socket reached its age. Connect again at once. */
  aged: 4003,
  /** Spike only: the same listener reconnected; this old socket is replaced. */
  replaced: 4004,
} as const;
