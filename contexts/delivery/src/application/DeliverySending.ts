/**
 * The error for a delivery cancelled while someone holds it: a dispatcher
 * or a machine has claimed it and may be sending it now. Cancelling it
 * then could not stop what is already on its way, so it is left to the
 * attempt under way, and the caller may try again once that is recorded.
 * Shared by the use case that refuses and by the API that answers with it.
 */
import { Schema } from "effect";
import { DeliveryId } from "../domain/DeliveryId.ts";

export class DeliverySending extends Schema.TaggedError<DeliverySending>()(
  "DeliverySending",
  {
    id: DeliveryId,
    message: Schema.String,
  },
) {}

/** The refusal of a cancel of a delivery someone holds. */
export const refuseSending = (id: DeliveryId): DeliverySending =>
  new DeliverySending({
    id,
    message: "This delivery is being sent. Try again in a moment.",
  });
