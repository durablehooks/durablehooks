/** Names one delivery: one request on its way to one destination. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("dlv");

export const DeliveryId = prefixed.schema.pipe(Schema.brand("DeliveryId"));
export type DeliveryId = typeof DeliveryId.Type;

export const generate = prefixed.generate(DeliveryId);

/**
 * The lowest identifier that could have been made at a given time: the
 * bound a list uses for "since this moment".
 */
export const floor = prefixed.floor(DeliveryId);
