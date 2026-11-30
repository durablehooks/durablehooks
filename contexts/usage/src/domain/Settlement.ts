/**
 * What the ledger tells one environment after recording a batch: the
 * hours of its reports, each with a version the ledger now holds or holds
 * newer than. The meter Worker passes it to the environment's object,
 * which marks those hours settled (`Metering.settle`).
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { SettledHour } from "./SettledHour.ts";

export class Settlement extends Schema.Class<Settlement>(
  "@durablehooks/usage/Settlement",
)({
  environmentId: EnvironmentId,
  /** Oldest first. */
  hours: Schema.Array(SettledHour),
}) {}
