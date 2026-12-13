/** A workspace a person belongs to, including ones with no environments yet. */
import { Schema } from "effect";
import { Environment } from "./Environment.ts";
import { Workspace } from "./Workspace.ts";

export const WorkspaceWithEnvironments = Schema.Struct({
  workspace: Workspace,
  environments: Schema.Array(Environment),
});
export type WorkspaceWithEnvironments = typeof WorkspaceWithEnvironments.Type;
