/**
 * How many environments, and how many workspaces, counted anything in a
 * range. The environments with no workspace count as environments, and as
 * no workspace.
 */
import { Schema } from "effect";
import { MeterCount } from "./Meter.ts";

export class ActiveCounts extends Schema.Class<ActiveCounts>(
  "@durablehooks/usage/ActiveCounts",
)({
  environments: MeterCount,
  workspaces: MeterCount,
}) {}
