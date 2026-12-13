/**
 * The workspaces a person is in and the environments of each: what the
 * top bar's switchers list, and where the dashboard opens. With `find`,
 * which picks one environment's place out of them.
 */
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import { WorkspaceWithEnvironments as Place } from "@durablehooks/tenancy/domain/WorkspaceWithEnvironments";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { PlacesTag } from "./tags.ts";

export { Place };

/**
 * Every workspace the person is in, each with its environments: what the
 * switchers list, and where the dashboard opens.
 */
export class ListPlaces extends Query.Service<ListPlaces>()(
  "places/ListPlaces",
  {
    success: Schema.Array(Place),
    error: Failure.Failure,
    staleTime: "1 minute",
    tags: [PlacesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.workspaces.places().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The place an environment is in, and the environment itself. */
export const find = (
  places: ReadonlyArray<Place>,
  environmentId: string,
): { readonly place: Place; readonly environment: Environment } | undefined => {
  for (const place of places) {
    const environment = place.environments.find(
      (each) => each.id === environmentId,
    );
    if (environment !== undefined) {
      return { place, environment };
    }
  }
  return undefined;
};
