/**
 * The people in a workspace, with their roles, as Settings lists them.
 */
import { Member } from "@durablehooks/tenancy/domain/Member";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

/** The people in a workspace. */
export class ListMembers extends Query.Service<ListMembers>()(
  "members/ListMembers",
  {
    args: { workspaceId: WorkspaceId },
    success: Schema.Array(Member),
    error: Failure.Failure,
    staleTime: "1 minute",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.workspaces.members({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
