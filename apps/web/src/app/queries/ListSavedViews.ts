/**
 * The person's own saved views of an environment, as the sidebar lists
 * them, oldest first. Tagged, so saving, renaming, saving again or
 * removing one reads them again. With sign-in off they are the stack's
 * developer's.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SavedView } from "@durablehooks/tenancy/domain/SavedView";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { SavedViewsTag } from "./tags.ts";

export class ListSavedViews extends Query.Service<ListSavedViews>()(
  "views/ListSavedViews",
  {
    args: { environmentId: EnvironmentId },
    success: Schema.Array(SavedView),
    error: Failure.Failure,
    staleTime: "5 minutes",
    tags: [SavedViewsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.savedViews.list({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
