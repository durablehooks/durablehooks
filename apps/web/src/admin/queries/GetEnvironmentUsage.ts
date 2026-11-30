import { OperatorEnvironmentUsage } from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

/**
 * One environment's usage over a window, from the ledger alone: minutes
 * behind its object, and still there once it is deleted.
 */
export class GetEnvironmentUsage extends Query.Service<GetEnvironmentUsage>()(
  "usage/GetEnvironmentUsage",
  {
    args: { environmentId: EnvironmentId, window: UsageWindow },
    success: OperatorEnvironmentUsage,
    error: Failure.Failure,
    staleTime: "30 seconds",
    refetchInterval: "1 minute",
    tags: [UsageTag, DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, window }) =>
        api.usage
          .environment({ params: { environmentId }, query: { window } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
