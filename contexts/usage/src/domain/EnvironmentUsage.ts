/**
 * An environment's usage over a range, with what the ledger knows of it
 * whatever the range: its workspace, its newest storage reading, when it
 * last reported, and whether its final report came (it was deleted).
 *
 * An environment the ledger has never heard of has no workspace, no
 * reading and no reports, and empty meters.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { MeterCount, MeterTotals } from "./Meter.ts";
import { WorkspaceRef } from "./UsageScope.ts";

export class EnvironmentUsage extends Schema.Class<EnvironmentUsage>(
  "@durablehooks/usage/EnvironmentUsage",
)({
  environmentId: EnvironmentId,
  workspaceId: Schema.NullOr(WorkspaceRef),
  meters: MeterTotals,
  /** The newest reading of its database's size, in bytes. */
  storageBytes: Schema.NullOr(MeterCount),
  /** When that reading was taken. */
  storageReadAt: Schema.NullOr(Schema.DateTimeUtc),
  /** When the newest report it sent was sent. */
  lastReportAt: Schema.NullOr(Schema.DateTimeUtc),
  /** When its final report was sent, as it was deleted. */
  finalReportAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}
