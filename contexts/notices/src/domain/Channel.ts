/**
 * Notice destinations. The original growth channel is the default for
 * operator activity, usage and alerts. Deploys require an explicit choice.
 */
import { Schema } from "effect";

export const Channel = Schema.Literals([
  "growth",
  "alerts",
  "usage",
  "deploys",
]);
export type Channel = typeof Channel.Type;
