/**
 * The routing an environment last had applied, for Connections, and for
 * the choices of a list's source and destination filters.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { RoutingTag } from "./tags.ts";

/** The routing in force in an environment: its destinations and connections. */
export class GetRouting extends Query.Service<GetRouting>()(
  "routing/GetRouting",
  {
    args: { environmentId: EnvironmentId },
    success: AppliedRouting,
    error: Failure.Failure,
    staleTime: "10 seconds",
    // `dh apply` changes it from a terminal: read again when the
    // environment says so (`services/Watcher.ts`), and now and then.
    refetchInterval: WatchRules.safetyRead,
    tags: [RoutingTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.routing.get({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
