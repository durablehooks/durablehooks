/**
 * The port through which the delivery context asks for the headers a
 * delivery is signed with as it is handed out (docs/signatures.md,
 * "Signing, when a delivery is handed out"): the counterpart, for its
 * headers, of `Destinations` for where it goes.
 *
 * The context knows nothing of signatures. It hands over the delivery,
 * its request and the moment of the hand-out, and sets what comes back
 * over the headers it forwards (`forwardedHeaders`). The host that holds
 * the signatures context answers it, from routing in force and the
 * environment's secrets.
 *
 * Answering may wait on things outside the environment (a key read for
 * the first time, an HMAC), and may write (a destination's first secret),
 * so `Deliveries.handOut` asks before it claims, and claims only over the
 * delivery as it read it. It fails with `SigningUnavailable` when the
 * headers cannot be made: the delivery is then not handed out, and stays
 * as it was.
 */
import { Context, type DateTime, type Effect } from "effect";
import type { Delivery } from "../domain/Delivery.ts";
import type { Headers, ReceivedRequest } from "../domain/ReceivedRequest.ts";
import type { SigningUnavailable } from "./SigningUnavailable.ts";

export class DeliverySigning extends Context.Service<
  DeliverySigning,
  {
    /**
     * The headers to set over the forwarded ones for this delivery of
     * this request, handed out at `at`.
     */
    readonly headers: (input: {
      readonly delivery: Delivery;
      readonly request: ReceivedRequest;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<Headers, SigningUnavailable>;
  }
>()("@durablehooks/delivery/application/DeliverySigning") {}
