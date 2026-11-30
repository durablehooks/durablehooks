/**
 * Whose usage a read is about: every tenant, one workspace, the
 * environments no workspace is known for, or one environment.
 *
 * A workspace is the sign-in system's organization identifier, as the
 * directory gives it. This context cannot import tenancy's `WorkspaceId`,
 * so here it is the plain text of one.
 *
 * `Unattributed` is the environments the ledger holds no workspace for:
 * every one with sign-in off, and any the directory had no row for when
 * they reported. They are one group, as a workspace is.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";

/** A workspace as the ledger stores it: the organization's identifier. */
export const WorkspaceRef = Schema.NonEmptyString;
export type WorkspaceRef = typeof WorkspaceRef.Type;

export const UsageScope = Schema.TaggedUnion({
  All: {},
  Workspace: { workspaceId: WorkspaceRef },
  Unattributed: {},
  Environment: { environmentId: EnvironmentId },
});
export type UsageScope = typeof UsageScope.Type;

/** Every tenant. */
export const all: UsageScope = { _tag: "All" };

/** The environments the ledger holds no workspace for. */
export const unattributed: UsageScope = { _tag: "Unattributed" };

/** One workspace's environments. */
export const workspace = (workspaceId: WorkspaceRef): UsageScope => ({
  _tag: "Workspace",
  workspaceId,
});

/** One environment. */
export const environment = (environmentId: EnvironmentId): UsageScope => ({
  _tag: "Environment",
  environmentId,
});
