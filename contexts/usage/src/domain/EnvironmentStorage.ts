/**
 * An environment's newest storage reading: how large its database was
 * when it last reported one. It shows who is near the most an object may
 * hold (10 GB), and is there if storage is ever billed.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { MeterCount } from "./Meter.ts";
import { WorkspaceRef } from "./UsageScope.ts";

/**
 * The most a Durable Object's SQLite storage may hold: 10 GB, as
 * Cloudflare's limits page states it. It does not say whether a GB there
 * is 10^9 or 2^30 bytes; this is the smaller, so a reading measured
 * against it is never nearer the limit than it is.
 */
export const durableObjectStorageLimitBytes = 10_000_000_000;

export class EnvironmentStorage extends Schema.Class<EnvironmentStorage>(
  "@durablehooks/usage/EnvironmentStorage",
)({
  environmentId: EnvironmentId,
  workspaceId: Schema.NullOr(WorkspaceRef),
  bytes: MeterCount,
  readAt: Schema.DateTimeUtc,
}) {}
