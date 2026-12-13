/**
 * The secrets an environment has (`GET /environments/:id/secrets`), by
 * their last four characters, never the secrets: for a destination's row
 * in Connections, which says when its signing secret was made or rolled,
 * and until when a previous one is still accepted.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { RoutingTag, VerificationTag } from "./tags.ts";

export class ListSecrets extends Query.Service<ListSecrets>()(
  "secrets/ListSecrets",
  {
    args: { environmentId: EnvironmentId },
    success: Schema.Array(SecretSummary),
    error: Failure.Failure,
    staleTime: "10 seconds",
    refetchInterval: WatchRules.safetyRead,
    // Removing a subscriber hides its key even if no secret was written.
    tags: [VerificationTag, RoutingTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.secrets.list({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
