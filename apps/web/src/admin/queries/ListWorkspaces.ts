import { defaultDirectoryPageSize } from "@durablehooks/api/AdminApi";
import { WorkspacePage } from "@durablehooks/tenancy/application/TenantDirectory";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag } from "./tags.ts";

/**
 * One page of every workspace, newest first, narrowed by a fragment of the
 * name. Read again whenever the directory changes.
 */
export class ListWorkspaces extends Query.Service<ListWorkspaces>()(
  "directory/ListWorkspaces",
  {
    args: {
      name: Schema.optional(Schema.String),
      before: Schema.optional(WorkspaceId),
    },
    success: WorkspacePage,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ name, before }) =>
        api.directory
          .workspaces({
            query: { name, before, limit: defaultDirectoryPageSize },
          })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
