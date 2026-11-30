/**
 * Where an environment's reporting stands as a whole: when it last sent a
 * report, and how many it has sent since the ledger last left it with
 * nothing unsettled. The second is what the wait before sending again
 * doubles with, so a ledger that is down is asked less and less often.
 */
import { Schema } from "effect";

export class FlushState extends Schema.Class<FlushState>(
  "@durablehooks/usage/FlushState",
)({
  /** When a report was last sent. Null until one is. */
  lastSentAt: Schema.NullOr(Schema.DateTimeUtc),
  /** Reports sent since nothing was last left unsettled. */
  unconfirmedSends: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}) {
  /** An environment that has never reported. */
  static readonly initial = new FlushState({
    lastSentAt: null,
    unconfirmedSends: 0,
  });
}
