/**
 * Which environments a read of environments answers for: every one the
 * ledger holds for a workspace (null for those with none), a given list,
 * or the first few ranked by one meter (largest first) across every
 * tenant.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { WorkspaceRef } from "./UsageScope.ts";

export const EnvironmentSelection = Schema.TaggedUnion({
  InWorkspace: { workspaceId: Schema.NullOr(WorkspaceRef) },
  Listed: { environmentIds: Schema.Array(EnvironmentId) },
  Ranked: {
    meter: Schema.NonEmptyString,
    limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  },
});
export type EnvironmentSelection = typeof EnvironmentSelection.Type;
