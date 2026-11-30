/**
 * Which workspaces a read of workspaces answers for: the first few ranked
 * by one meter (largest first), or a given list, such as a page of the
 * control plane's list of workspaces.
 *
 * A meter is any name, known to this code or not, as the ledger stores it.
 * The ranking includes the environments with no workspace, as one group.
 */
import { Schema } from "effect";
import { WorkspaceRef } from "./UsageScope.ts";

export const WorkspaceSelection = Schema.TaggedUnion({
  Ranked: {
    meter: Schema.NonEmptyString,
    limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  },
  Listed: { workspaceIds: Schema.Array(WorkspaceRef) },
});
export type WorkspaceSelection = typeof WorkspaceSelection.Type;
