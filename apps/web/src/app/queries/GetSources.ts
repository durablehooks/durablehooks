/**
 * An environment's sources (`GET /environments/:id/sources`): each one
 * routing names or a webhook came from in the last day, how it verifies,
 * its secret's state, the day's verdicts and how many are held now. For
 * Connections, a source's own screen, the Overview's banners, and a
 * request's Verification card.
 *
 * What it says changes when routing is applied, when a webhook arrives or
 * is checked again, and when a secret is set: it carries the tags of all
 * three, so a change pushed by the environment's watcher reads it again.
 */
import { SourcesOverview } from "@durablehooks/api/Sources";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag, RoutingTag, VerificationTag } from "./tags.ts";

export class GetSources extends Query.Service<GetSources>()(
  "sources/GetSources",
  {
    args: { environmentId: EnvironmentId },
    success: SourcesOverview,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [VerificationTag, DeliveriesTag, RoutingTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.sources.list({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
