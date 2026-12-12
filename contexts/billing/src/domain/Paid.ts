/** Paid plan names in the public API. */
import { Schema } from "effect";
export const Paid = Schema.Literals(["pro", "scale"]);
export type Paid = typeof Paid.Type;
