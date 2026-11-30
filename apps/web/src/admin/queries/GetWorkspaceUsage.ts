import { OperatorWorkspaceUsageDetail } from "@durablehooks/api/AdminApi";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

/**
 * One workspace's usage over a window, with every environment the ledger
 * holds for it, deleted ones too. Apart from the directory's read of the
 * workspace, so its screen answers while the ledger does not.
 */
export class GetWorkspaceUsage extends Query.Service<GetWorkspaceUsage>()(
  "usage/GetWorkspaceUsage",
  {
    args: { workspaceId: WorkspaceId, window: UsageWindow },
    success: OperatorWorkspaceUsageDetail,
    error: Failure.Failure,
    staleTime: "30 seconds",
    refetchInterval: "1 minute",
    tags: [UsageTag, DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ workspaceId, window }) =>
        api.usage
          .workspace({ params: { workspaceId }, query: { window } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
