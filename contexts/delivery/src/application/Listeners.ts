/**
 * The port through which an environment tells the machine listening to it
 * that there may be work: the counterpart, for deliveries that go
 * `via: "listen"`, of `DispatchQueue`.
 *
 * A machine is never handed a delivery. It is nudged, and asks for the
 * oldest one itself (`Deliveries.take`), so a delivery is only ever held by
 * a machine that is there to ask. A nudge names no delivery, and a lost one
 * costs nothing that the sweep does not make up for.
 */
import { Context, type Effect } from "effect";

export class Listeners extends Context.Service<
  Listeners,
  {
    /**
     * Tells the machine listening, if there is one, that there may be a
     * delivery to take. Answers whether a machine was there to tell. It
     * never fails: a machine that cannot be told is not there.
     */
    readonly nudge: Effect.Effect<boolean>;
  }
>()("@durablehooks/delivery/application/Listeners") {}
