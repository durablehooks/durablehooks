/**
 * The error for an attempt a delivery does not have: no attempt by that
 * identifier, or one of another delivery. Shared by the use case that
 * reads one and by the API that answers with it.
 */
import { Schema } from "effect";
import { AttemptId } from "../domain/AttemptId.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";

export class AttemptNotFound extends Schema.TaggedError<AttemptNotFound>()(
  "AttemptNotFound",
  {
    deliveryId: DeliveryId,
    id: AttemptId,
  },
) {}
