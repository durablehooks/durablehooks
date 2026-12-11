/**
 * The period an allowance is counted over (docs/billing.md, "The
 * period"): the calendar month in UTC. Paid plans will follow their
 * subscription's cycle once there is one; both are a span of whole hours,
 * which is all the ledger needs to sum them.
 */
import { DateTime, Schema } from "effect";

export class BillingPeriod extends Schema.Class<BillingPeriod>(
  "@durablehooks/billing/BillingPeriod",
)({
  /** The first moment in it: midnight UTC on the first of a month. */
  start: Schema.DateTimeUtc,
  /** The first moment after it: the start of the next. */
  end: Schema.DateTimeUtc,
}) {
  /** The calendar month in UTC that a moment falls in. */
  static containing(at: DateTime.Utc): BillingPeriod {
    const start = DateTime.startOf(DateTime.toUtc(at), "month");
    return new BillingPeriod({
      start,
      end: DateTime.add(start, { months: 1 }),
    });
  }

  /** Whether a moment falls in it. */
  contains(at: DateTime.Utc): boolean {
    const millis = DateTime.toEpochMillis(at);
    return (
      millis >= DateTime.toEpochMillis(this.start) &&
      millis < DateTime.toEpochMillis(this.end)
    );
  }
}
