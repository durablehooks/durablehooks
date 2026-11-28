/**
 * A delivery as the screens that open one read it: the delivery with every
 * attempt made at it. A read model, in its own module so the API and its
 * clients can name it without loading the use cases that read it.
 */
import { Schema } from "effect";
import { Attempt } from "../domain/Attempt.ts";
import { Delivery } from "../domain/Delivery.ts";

/** A delivery with every attempt made at it, first to last. */
export class DeliveryDetail extends Schema.Class<DeliveryDetail>(
  "@durablehooks/delivery/DeliveryDetail",
)({
  delivery: Delivery,
  attempts: Schema.Array(Attempt),
}) {}
