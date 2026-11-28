/**
 * An environment's activity over a window, the figures Overview draws and
 * the count of failures beside the Deliveries tab. Polled, because an
 * environment cannot yet push what it receives.
 */
import { Activity } from "@durablehooks/delivery/application/Activity";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

/**
 * What an environment received and delivered over a window. Read again
 * every few seconds while a screen shows it: that is what "Live" means
 * until an environment can push.
 */
export class GetActivity extends Query.Service<GetActivity>()(
  "activity/GetActivity",
  {
    args: { environmentId: EnvironmentId, window: Window },
    success: Activity,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: "5 seconds",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, window }) =>
        api.activity
          .get({ params: { environmentId }, query: { window } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
