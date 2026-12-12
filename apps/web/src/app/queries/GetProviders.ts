/** Only offer sign-in for the provider apps configured on this deployment. */
import { Catalogue } from "@durablehooks/api/Providers";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

export class GetProviders extends Query.Service<GetProviders>()(
  "routing/GetProviders",
  {
    args: { environmentId: EnvironmentId },
    success: Catalogue,
    error: Failure.Failure,
    staleTime: "5 minutes",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.routing.providers({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
