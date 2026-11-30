/**
 * The queue an environment sends its usage reports on, its dead-letter
 * queue, and the form a report takes on it (docs/usage.md, "The queue").
 *
 * An environment's alarm puts one message per report on `UsageReportQueue`;
 * the meter Worker takes them off, writes them to the ledger and tells each
 * environment which hours it holds. A report is its JSON form
 * (`UsageReportMessage`), as every value that leaves the object is.
 *
 * Both queues are in the EU, as the dispatch queue is (`Jurisdiction.ts`):
 * Cloudflare requires a dead-letter queue to be in its source queue's
 * jurisdiction. Without one, a message that runs out of retries is
 * deleted. The dead-letter queue is named on the consumer, which declares
 * it; nothing sends to it directly.
 *
 * The queue is there to take bursts and to let the meter write many
 * reports at once, not to make delivery sure: the environment sends what
 * the ledger has not confirmed again, whatever became of a message.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import { Schema } from "effect";
import { jurisdiction } from "./Jurisdiction.ts";

export const UsageReportQueue = Cloudflare.Queues.Queue("UsageReportsEu", {
  jurisdiction,
});

export const UsageReportDeadLetters = Cloudflare.Queues.Queue(
  "UsageReportsDeadEu",
  { jurisdiction },
);

/** A report as a message carries it: its JSON form. */
export const UsageReportMessage = Schema.toCodecJson(UsageReport);
