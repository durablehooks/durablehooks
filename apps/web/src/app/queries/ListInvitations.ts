/**
 * A workspace's pending invitations, newest first, as Members lists them
 * to someone who may invite: those that have not been answered, revoked,
 * or run out, with roles no higher than the reader's own.
 */
import { PendingInvitation } from "@durablehooks/tenancy/domain/Invitation";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { InvitationsTag } from "./tags.ts";

export class ListInvitations extends Query.Service<ListInvitations>()(
  "invitations/ListInvitations",
  {
    args: { workspaceId: WorkspaceId },
    success: Schema.Array(PendingInvitation),
    error: Failure.Failure,
    staleTime: "1 minute",
    tags: [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.invitations.pending({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
