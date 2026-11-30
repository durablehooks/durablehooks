import { WorkspaceDetail } from "@durablehooks/tenancy/application/TenantDirectory";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag } from "./tags.ts";

/** One workspace, its members and its environments. */
export class GetWorkspace extends Query.Service<GetWorkspace>()(
  "directory/GetWorkspace",
  {
    args: { workspaceId: WorkspaceId },
    success: WorkspaceDetail,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ workspaceId }) =>
        api.directory
          .workspace({ params: { workspaceId } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
