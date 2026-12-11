/**
 * The error for a delivery cancelled once it is no longer pending:
 * delivered, failed or cancelled already, there is nothing left to stop.
 * Shared by the use case that refuses and by the API that answers with it.
 */
import { Schema } from "effect";
import { DeliveryStatus } from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";

export class DeliverySettled extends Schema.TaggedError<DeliverySettled>()(
  "DeliverySettled",
  {
    id: DeliveryId,
    status: DeliveryStatus,
    message: Schema.String,
  },
) {}

/** The refusal of a cancel of a delivery that is `status` already. */
export const refuseSettled = (
  id: DeliveryId,
  status: DeliveryStatus,
): DeliverySettled =>
  new DeliverySettled({
    id,
    status,
    message: `This delivery is ${status} already. Replay it to send it again.`,
  });
