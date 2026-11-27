/**
 * An environment as the directory knows it: who owns it and what it is
 * called. Its webhook data lives elsewhere, in the environment's own
 * database; this record is how a request finds that database and how access
 * to it is decided.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { EnvironmentSlug } from "./EnvironmentSlug.ts";
import { DisplayName, WorkspaceId } from "./Workspace.ts";

export class Environment extends Schema.Class<Environment>(
  "@durablehooks/tenancy/Environment",
)({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtc,
}) {}
