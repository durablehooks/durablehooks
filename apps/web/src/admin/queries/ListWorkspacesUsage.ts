import { OperatorWorkspacesUsage } from "@durablehooks/api/AdminApi";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

/**
 * The usage of the workspaces a page of the Workspaces list shows, one row
 * per identifier in the order given. A second read beside the directory's,
 * so the list draws without it and gains its numbers when they arrive.
 */
export class ListWorkspacesUsage extends Query.Service<ListWorkspacesUsage>()(
  "usage/ListWorkspacesUsage",
  {
    args: {
      window: UsageWindow,
      ids: Schema.Array(WorkspaceId),
    },
    success: OperatorWorkspacesUsage,
    error: Failure.Failure,
    staleTime: "30 seconds",
    refetchInterval: "1 minute",
    tags: [UsageTag, DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ window, ids }) =>
        api.usage
          .workspaces({ query: { window, ids } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
