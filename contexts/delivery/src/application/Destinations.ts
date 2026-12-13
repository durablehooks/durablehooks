/**
 * The port through which the delivery context asks where a destination
 * points now: the counterpart, for a delivery already made, of the targets
 * `Requests.receive` is given for a new one.
 *
 * A delivery is the fixed unit, and may be attempted over a day of retries,
 * or replayed long after. Each attempt goes where its destination points
 * when the attempt is handed out, so a URL fixed in routing reaches the
 * deliveries waiting for it. The context never reads routing itself: the
 * host that holds both answers this from routing in force.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { DeliveryTarget } from "../domain/Delivery.ts";

export class Destinations extends Context.Service<
  Destinations,
  {
    /**
     * What routing has for the destination of this name now, or `None` if
     * routing no longer has it or changed the action the delivery would run.
     */
    readonly find: (
      name: string,
      queuedUrl: string,
    ) => Effect.Effect<Option.Option<DeliveryTarget>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Destinations") {}
