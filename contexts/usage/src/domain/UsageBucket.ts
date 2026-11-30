/**
 * One step of a series read from the ledger: an hour or a UTC day, by its
 * start, and the totals of each meter in it. A meter with nothing in the
 * step is left out, so an empty step has no meters at all.
 */
import { Schema } from "effect";
import { MeterTotals } from "./Meter.ts";

export class UsageBucket extends Schema.Class<UsageBucket>(
  "@durablehooks/usage/UsageBucket",
)({
  start: Schema.DateTimeUtc,
  meters: MeterTotals,
}) {}
