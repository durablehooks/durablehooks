/**
 * One invitation, as the person it was sent to reads it: the workspace,
 * who invited them, the role, and where it stands. Anyone else, or an
 * identifier that never was, is told there is none (`not-found`), the
 * same way either way; an account whose address is not confirmed is
 * refused (`forbidden`).
 */
import {
  InvitationId,
  ReceivedInvitation,
} from "@durablehooks/tenancy/domain/Invitation";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { InvitationsTag } from "./tags.ts";

export class GetInvitation extends Query.Service<GetInvitation>()(
  "invitations/GetInvitation",
  {
    args: { invitationId: InvitationId },
    success: ReceivedInvitation,
    error: Failure.Failure,
    staleTime: "1 minute",
    tags: [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.invitations.read({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
