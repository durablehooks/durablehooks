/** One hand-out of a delivery. Neither a replay nor a lapse reuses it. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("clm");

export const ClaimId = prefixed.schema.pipe(Schema.brand("ClaimId"));
export type ClaimId = typeof ClaimId.Type;
export const generate = prefixed.generate(ClaimId);
