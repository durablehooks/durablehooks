/**
 * Who an environment's alerts go to (`GET /environments/:id/alerts`):
 * whether the members are mailed and whether mail is offered here, and the
 * webhook by its host and last four, never its address. Read by Settings'
 * Alerts section, and by the Issues screen and the Overview, which say in
 * a line whether anyone is told.
 *
 * Alerts are not in the environment's change log, so nothing is pushed:
 * the commands that change them invalidate `AlertsTag`, and the safety
 * read catches a change made elsewhere.
 */
import { AlertsView } from "@durablehooks/api/Alerts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { AlertsTag } from "./tags.ts";

export class GetAlerts extends Query.Service<GetAlerts>()("alerts/GetAlerts", {
  args: { environmentId: EnvironmentId },
  success: AlertsView,
  error: Failure.Failure,
  staleTime: "10 seconds",
  refetchInterval: WatchRules.safetyRead,
  tags: [AlertsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.alerts.get({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
