/** The shared wire names for plan refusals. */
import { Schema } from "effect";
/** Which of a plan's limits was reached. */
export const Limit = Schema.Literals([
  "environments",
  "members",
  "workspaces",
  "retries",
]);
export type Limit = typeof Limit.Type;
