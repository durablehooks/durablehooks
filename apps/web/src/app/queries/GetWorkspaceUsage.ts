/**
 * A workspace's plan and what it used in the period
 * (`GET /workspaces/:id/usage`, docs/billing.md, "What a workspace sees"):
 * the plan's limits, billable deliveries against the allowance, where
 * that stands, and each environment's share. `{ billing: false }` on a
 * deployment that holds nobody to a plan. Read by Settings, which lists
 * Usage only where billing is on, and by the Overview, which says from
 * `near` on that the workspace is running out.
 *
 * It is the ledger's, a few minutes behind, and in no environment's
 * change log, so nothing is pushed: the safety read each minute is all
 * that keeps it fresh, which is as fresh as the ledger is.
 */
import { WorkspaceUsage } from "@durablehooks/api/Billing";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { UsageTag } from "./tags.ts";

export class GetWorkspaceUsage extends Query.Service<GetWorkspaceUsage>()(
  "usage/GetWorkspaceUsage",
  {
    args: { workspaceId: WorkspaceId },
    success: WorkspaceUsage,
    error: Failure.Failure,
    staleTime: "1 minute",
    refetchInterval: WatchRules.safetyRead,
    tags: [UsageTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.usage.workspace({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
