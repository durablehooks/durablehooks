/** Names one attempt: one try at sending a delivery. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("att");

export const AttemptId = prefixed.schema.pipe(Schema.brand("AttemptId"));
export type AttemptId = typeof AttemptId.Type;

export const generate = prefixed.generate(AttemptId);
