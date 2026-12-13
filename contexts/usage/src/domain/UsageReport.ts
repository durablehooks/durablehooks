/**
 * What an environment sends the ledger: its totals for some hours.
 *
 * Totals, never increments: "hour H, `requests` = 412". Each hour carries
 * the version its row had when it was read, which only goes up, and the
 * ledger keeps the newest it has seen. So a report sent twice, or out of
 * order, changes nothing, and a corrected total can replace a wrong one.
 *
 * It is sent as its JSON form, on a queue whose messages may be 128 KB; a
 * week of hours, the most one report holds, is a few kilobytes. Nothing in
 * it is a webhook's body, header or URL: only counts.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { MeterCount, MeterTotals } from "./Meter.ts";

/**
 * How many counts a row has been given: one more with each. The first
 * count makes it 1, so 0 is "nothing confirmed" on the object's side.
 */
export const Version = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export type Version = typeof Version.Type;

/** One hour's totals, at one version. */
export class HourTotals extends Schema.Class<HourTotals>(
  "@durablehooks/usage/HourTotals",
)({
  /** The start of the hour, in UTC. */
  hour: Schema.DateTimeUtc,
  version: Version,
  /** The total of each meter, by name. Omitted verified meters are unsupported. Other omissions count as zero. */
  meters: MeterTotals,
}) {}

export class UsageReport extends Schema.Class<UsageReport>(
  "@durablehooks/usage/UsageReport",
)({
  environmentId: EnvironmentId,
  sentAt: Schema.DateTimeUtc,
  /** Oldest first. */
  hours: Schema.Array(HourTotals),
  /** The size of the environment's database, or null if it could not be read. */
  storageBytes: Schema.NullOr(MeterCount),
  /** True only for the last report of an environment being deleted. */
  final: Schema.Boolean,
}) {}
