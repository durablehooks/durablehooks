/**
 * What replaying a request would do now, as the environment says it
 * (`ReplayConditions.ts`): where it would go, and whether it would be
 * refused. A request page reads it only to know whether replaying is
 * offered at all: one its source now enforces verification for, and that
 * was never verified, is not replayed, so no button says it would be.
 *
 * The question before a replay never shows this read: it reads its own,
 * fresh, when it opens (`PlanReplay` on the request page), and what it
 * shows is what is sent back to confirm.
 */
import { ReplayPlan } from "@durablehooks/delivery/application/ReplayConditions";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag, RoutingTag, VerificationTag } from "./tags.ts";

export class GetReplayPlan extends Query.Service<GetReplayPlan>()(
  "requests/GetReplayPlan",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    success: ReplayPlan,
    error: Failure.Failure,
    staleTime: "2 seconds",
    refetchInterval: WatchRules.safetyRead,
    // Routing (a source's check), a verdict checked again, and replays
    // elsewhere all change it.
    tags: [RoutingTag, VerificationTag, DeliveriesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.requests
          .replayPlan({ params, query: {} })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
