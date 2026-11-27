/**
 * The queue between an environment and the dispatcher. An environment puts a
 * message on it for each delivery it owes; the dispatcher Worker takes them
 * off and sends the deliveries.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";

export const DeliveryDispatch = Cloudflare.Queues.Queue("DeliveryDispatch");
