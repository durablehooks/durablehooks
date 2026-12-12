import * as Cloudflare from "@alchemy.run/cloudflare";
import { jurisdiction } from "./Jurisdiction.ts";
/** A workspace ID wakes one account. A cursor continues a scheduled sweep. */
export const BillingQueue = Cloudflare.Queues.Queue("BillingEu", {
  jurisdiction,
});
export const BillingDead = Cloudflare.Queues.Queue("BillingDeadEu", {
  jurisdiction,
});
