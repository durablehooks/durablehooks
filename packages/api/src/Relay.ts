/**
 * The relay's wire protocol (docs/relay.md, section 1): the socket `dh listen`
 * holds to an environment's object, through the API Worker. It is shared by
 * the three parties to it: the API Worker, which checks who is connecting
 * and passes the upgrade on; the object, which accepts it; and `dh`.
 *
 * A frame is one text message holding the JSON form of one member of `Down`
 * (object to machine) or `Up` (machine to object), the way values already
 * cross between a Worker and the object. The heartbeat is the two literal
 * texts `ping` and `pong`, which are not JSON: the runtime answers `ping`
 * for the object, without waking it, only when the message matches exactly.
 *
 * Every frame is defined here, so the file is the whole protocol: `Connect`,
 * `Welcome`, `Superseded`, the heartbeat and the close codes hold the socket
 * up; `Waiting`, `Take`, `Job`, `Nothing`, `Outcome`, `Settled` and
 * `Forgotten` carry deliveries on it. What the frames carry is the delivery
 * context's: who a listener is (`ListenerId`, `MachineName`) and the rules
 * for its sockets (`Listener.ts`), of which this only names the timings a
 * machine is told.
 */
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import {
  AttemptOutcome,
  DurationMillis,
} from "@durablehooks/delivery/domain/Attempt";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { MachineName } from "@durablehooks/delivery/domain/MachineName";
import { Schema, SchemaTransformation } from "effect";

/** The version of this protocol, as `Connect` carries it. */
export const protocolVersion = "1";

/** The query of the upgrade request. */
export const Connect = Schema.Struct({
  protocol: Schema.Literal(protocolVersion),
  /** Made once by a `dh listen` process, kept across its reconnects. */
  listener: ListenerId,
  machine: MachineName,
});
export type Connect = typeof Connect.Type;

// From the object to the machine.

/** The first frame on every socket. */
export class Welcome extends Schema.TaggedClass<Welcome>()("Welcome", {
  /** How often to send `ping`. */
  heartbeatSeconds: Schema.Int,
  /** The socket is closed at this age. Connect again before then. */
  reconnectWithinSeconds: Schema.Int,
}) {}

/** There may be a delivery to take. A nudge: it names none. */
export class Waiting extends Schema.TaggedClass<Waiting>()("Waiting", {}) {}

/** The answer to `Take` when there is a delivery: the request to make. */
export class Job extends Schema.TaggedClass<Job>()("Job", {
  job: DispatchJob,
}) {}

/** The answer to `Take` when there is none. */
export class Nothing extends Schema.TaggedClass<Nothing>()("Nothing", {}) {}

/** The answer to `Outcome`: the attempt is recorded. */
export class Settled extends Schema.TaggedClass<Settled>()("Settled", {
  deliveryId: DeliveryId,
  status: DeliveryStatus,
}) {}

/**
 * The answer to `Outcome` for a delivery the environment does not have, so
 * the machine stops sending it again. Nothing was recorded.
 */
export class Forgotten extends Schema.TaggedClass<Forgotten>()("Forgotten", {
  deliveryId: DeliveryId,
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
  Forgotten,
  Superseded,
]);
export type Down = typeof Down.Type;

// From the machine to the object.

/** Give me the oldest delivery that is waiting for a machine. */
export class Take extends Schema.TaggedClass<Take>()("Take", {}) {}

/**
 * What came of sending a job. No `startedAt`: the object stamps the attempt
 * when this arrives, less the duration, since a laptop's clock is not
 * trusted to order attempts.
 */
export class Outcome extends Schema.TaggedClass<Outcome>()("Outcome", {
  deliveryId: DeliveryId,
  /**
   * An attempt never takes less than no time, but a `dh` that timed one on
   * a wall clock that stepped back could say it did. Such a frame is read
   * as taking none, rather than refused: refused, the machine would keep
   * the outcome and send it again for ever.
   */
  durationMillis: Schema.Int.pipe(
    Schema.decodeTo(
      DurationMillis,
      SchemaTransformation.transform({
        decode: (millis) => Math.max(0, millis),
        encode: (millis) => millis,
      }),
    ),
  ),
  outcome: AttemptOutcome,
}) {}

export const Up = Schema.Union([Take, Outcome]);
export type Up = typeof Up.Type;

/** A frame from the object, as the text message that carries it. */
export const DownFrame = Schema.fromJsonString(Schema.toCodecJson(Down));
/** A frame from the machine, as the text message that carries it. */
export const UpFrame = Schema.fromJsonString(Schema.toCodecJson(Up));

/** The heartbeat, answered by the runtime for the object. */
export const ping = "ping";
export const pong = "pong";

/** The close codes the relay gives a meaning to. */
export const CloseCode = {
  /** Another listener took over, after `Superseded`. Stop. */
  superseded: 4001,
  /** The protocol version is not spoken. Stop, and update `dh`. */
  unsupported: 4002,
  /** The socket reached its age. Connect again at once. */
  aged: 4003,
  /** A newer socket of the same listener replaced this one. */
  replaced: 4004,
  /**
   * A frame from the machine was not one of this protocol's: the two sides
   * disagree about it, so the socket is closed with WebSocket's own code
   * for data that is not what was agreed, and the reason says which.
   */
  unreadable: 1007,
} as const;

/** How often the machine sends `ping`. */
export const heartbeatSeconds = 30;
/** How long the machine waits for `pong` before dropping the socket. */
export const pongWithinSeconds = 10;

// Kept while `dh` and the integration tests still import these from here;
// each has a home of its own now, from which they should be imported.
export {
  machineNameMaxLength,
  MachineName,
} from "@durablehooks/delivery/domain/MachineName";
export { Listening, Presence } from "./Presence.ts";
/**
 * The API Worker's header to the object; its home is
 * `@durablehooks/environment/PrincipalHeader`, which this must match until
 * `test/integration/hosted.test.ts` imports it from there.
 */
export const principalHeader = "x-durablehooks-principal";
