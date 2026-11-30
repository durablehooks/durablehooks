/**
 * One hour of an environment's own meter, as its object keeps it: the
 * totals, and where they stand with the ledger.
 *
 * Three versions say that. `version` goes up by one with every count added
 * to the hour. `sentVersion` is the newest version put in a report, and
 * `settledVersion` the newest the ledger confirmed it holds. An hour is
 * unsettled while it has counts the ledger has not confirmed, and unsent
 * while it has counts no report has carried yet. `sentAt` is when a report
 * last carried it: the wait to send it again runs from there.
 */
import { Schema } from "effect";
import { MeterTotals } from "./Meter.ts";
import { HourTotals, Version } from "./UsageReport.ts";

/** A version the hour has reached with the ledger: 0 until it reaches one. */
const VersionOrNone = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export class MeterHour extends Schema.Class<MeterHour>(
  "@durablehooks/usage/MeterHour",
)({
  /** The start of the hour, in UTC. */
  hour: Schema.DateTimeUtc,
  version: Version,
  sentVersion: VersionOrNone,
  settledVersion: VersionOrNone,
  /** When a report last carried the hour. Null until one has. */
  sentAt: Schema.NullOr(Schema.DateTimeUtc),
  meters: MeterTotals,
}) {
  /** It has counts the ledger has not confirmed. */
  get isUnsettled(): boolean {
    return this.version > this.settledVersion;
  }

  /** It has counts no report has carried yet. */
  get isUnsent(): boolean {
    return this.version > this.sentVersion;
  }

  /**
   * It was sent, and is waiting for the ledger to confirm it: unsettled,
   * with nothing counted since.
   */
  get isWaiting(): boolean {
    return this.isUnsettled && !this.isUnsent;
  }

  /** The hour as a report carries it. */
  get totals(): HourTotals {
    return new HourTotals({
      hour: this.hour,
      version: this.version,
      meters: this.meters,
    });
  }
}
