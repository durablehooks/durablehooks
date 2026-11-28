/**
 * The error for a delivery that does not exist. Shared by the use cases that
 * look one up and by the API that answers with it.
 */
import { Schema } from "effect";
import { DeliveryId } from "../domain/DeliveryId.ts";

export class DeliveryNotFound extends Schema.TaggedError<DeliveryNotFound>()(
  "DeliveryNotFound",
  {
    id: DeliveryId,
  },
) {}
