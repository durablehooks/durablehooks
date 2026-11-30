/**
 * Where an environment's reporting stands as a whole: how many reports it
 * has sent since the ledger last left it with nothing unsettled. That is
 * what the wait before sending an hour again doubles with, so a ledger
 * that is down is asked less and less often. When each hour was sent is
 * the hour's own (`MeterHour.sentAt`), not the object's.
 */
import { Schema } from "effect";

export class FlushState extends Schema.Class<FlushState>(
  "@durablehooks/usage/FlushState",
)({
  /** Reports sent since nothing was last left unsettled. */
  unconfirmedSends: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}) {
  /** An environment that has never reported. */
  static readonly initial = new FlushState({ unconfirmedSends: 0 });
}
