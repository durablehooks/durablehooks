import * as Cloudflare from "@alchemy.run/cloudflare";
import { jurisdiction } from "./Jurisdiction.ts";
/** A wake-up carries only a workspace id. D1 holds all outstanding work. */
export const BillingQueue = Cloudflare.Queues.Queue("BillingEu", {
  jurisdiction,
});
export const BillingDead = Cloudflare.Queues.Queue("BillingDeadEu", {
  jurisdiction,
});
