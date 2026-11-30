/**
 * A workspace's usage over a range: the total of each meter across its
 * environments, and how many of them had any. The environments with no
 * workspace are one group, with a null workspace.
 */
import { Schema } from "effect";
import { MeterCount, MeterTotals } from "./Meter.ts";
import { WorkspaceRef } from "./UsageScope.ts";

export class WorkspaceUsage extends Schema.Class<WorkspaceUsage>(
  "@durablehooks/usage/WorkspaceUsage",
)({
  /** Null for the environments no workspace is known for. */
  workspaceId: Schema.NullOr(WorkspaceRef),
  meters: MeterTotals,
  /** How many of its environments counted anything in the range. */
  activeEnvironments: MeterCount,
}) {}
