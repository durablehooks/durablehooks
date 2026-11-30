/**
 * The ledger's word that it holds an hour: the hour, and the version of its
 * totals it stored. The object marks the hour settled up to that version; a
 * count added since leaves it unsettled, to be reported again.
 */
import { Schema } from "effect";
import { Version } from "./UsageReport.ts";

export class SettledHour extends Schema.Class<SettledHour>(
  "@durablehooks/usage/SettledHour",
)({
  /** The start of the hour, in UTC. */
  hour: Schema.DateTimeUtc,
  version: Version,
}) {}
