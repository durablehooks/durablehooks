/**
 * An environment's newest storage reading: how large its database was
 * when it last reported one. It shows who is near the most an object may
 * hold (10 GB), and is there if storage is ever billed.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { MeterCount } from "./Meter.ts";
import { WorkspaceRef } from "./UsageScope.ts";

export class EnvironmentStorage extends Schema.Class<EnvironmentStorage>(
  "@durablehooks/usage/EnvironmentStorage",
)({
  environmentId: EnvironmentId,
  workspaceId: Schema.NullOr(WorkspaceRef),
  bytes: MeterCount,
  readAt: Schema.DateTimeUtc,
}) {}
