/**
 * The queue between an environment and the dispatcher. An environment puts a
 * message on it for each delivery it owes; the dispatcher Worker takes them
 * off and sends the deliveries.
 *
 * Its messages are kept in the EU (`Jurisdiction.ts`). The logical id says
 * so because it had to change with the jurisdiction: a queue replaced under
 * the same id keeps its consumer on the old queue, since Alchemy updates the
 * consumer in place before the new queue's id is known, and the old queue is
 * then deleted with it. A new id makes a new consumer for the new queue and
 * removes the old pair together.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { jurisdiction } from "./Jurisdiction.ts";

export const DeliveryDispatch = Cloudflare.Queues.Queue("DeliveryDispatchEu", {
  jurisdiction,
});
