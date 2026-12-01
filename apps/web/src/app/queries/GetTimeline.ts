/**
 * A request's timeline (docs/timeline.md): its stages and a lane per
 * delivery, worked out by the API. It changes as its deliveries do and when
 * it is checked again, so it carries both tags: what the environment pushes
 * reads it again (`ReadAgain`), and it asks on its own only once a minute,
 * as a safety net, never every few seconds (`WatchRules.safetyRead`).
 */
import { Timeline } from "@durablehooks/api/Timeline";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag, VerificationTag } from "./tags.ts";

export class GetTimeline extends Query.Service<GetTimeline>()(
  "requests/GetTimeline",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    success: Timeline,
    error: Failure.Failure,
    staleTime: "2 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag, VerificationTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.timeline.request({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
