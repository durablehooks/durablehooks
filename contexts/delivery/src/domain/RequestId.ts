/** Names one request: one webhook as it was received. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("req");

export const RequestId = prefixed.schema.pipe(Schema.brand("RequestId"));
export type RequestId = typeof RequestId.Type;

export const generate = prefixed.generate(RequestId);
