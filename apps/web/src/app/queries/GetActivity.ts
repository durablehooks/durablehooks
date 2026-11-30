/**
 * An environment's activity over a window, the figures Overview draws.
 * Read again when the environment says something changed
 * (`services/Watcher.ts`).
 */
import { Activity } from "@durablehooks/delivery/application/Activity";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { DeliveriesTag } from "./tags.ts";

/**
 * What an environment received and delivered over a window. Read again
 * when the environment says something changed, every few seconds while it
 * cannot, and on its own now and then in case a change was missed.
 */
export class GetActivity extends Query.Service<GetActivity>()(
  "activity/GetActivity",
  {
    args: { environmentId: EnvironmentId, window: Window },
    success: Activity,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag],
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
