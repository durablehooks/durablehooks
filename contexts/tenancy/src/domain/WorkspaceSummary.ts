/**
 * A workspace as an operator sees it across tenants: its name, when it was
 * made, and how big it is. Workspaces are the sign-in system's
 * organizations, so this is read from its tables and ours together.
 */
import { Schema } from "effect";
import { WorkspaceId } from "./Workspace.ts";

export class WorkspaceSummary extends Schema.Class<WorkspaceSummary>(
  "@durablehooks/tenancy/WorkspaceSummary",
)({
  id: WorkspaceId,
  name: Schema.String,
  createdAt: Schema.DateTimeUtc,
  memberCount: Schema.Int,
  environmentCount: Schema.Int,
}) {}
