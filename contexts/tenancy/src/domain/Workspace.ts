/**
 * A workspace is the unit of membership: people belong to workspaces, and a
 * workspace owns environments. It is the sign-in system's organization, so
 * its identifier is that system's too.
 */
import { Schema } from "effect";

export const WorkspaceId = Schema.NonEmptyString.pipe(
  Schema.brand("WorkspaceId"),
);
export type WorkspaceId = typeof WorkspaceId.Type;

/** A name people read: not empty, no surrounding space, at most 64 long. */
export const DisplayName = Schema.String.check(
  Schema.isPattern(/^\S(?:.{0,62}\S)?$/, {
    message: "Expected 1 to 64 characters with no space at either end",
  }),
);
export type DisplayName = typeof DisplayName.Type;

export class Workspace extends Schema.Class<Workspace>(
  "@durablehooks/tenancy/Workspace",
)({
  id: WorkspaceId,
  name: Schema.String,
}) {}
