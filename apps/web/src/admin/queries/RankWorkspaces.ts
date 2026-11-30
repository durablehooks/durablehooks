import { OperatorWorkspacesUsage } from "@durablehooks/api/AdminApi";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

/**
 * The workspaces that counted the most of a meter over a window, largest
 * first: only those with any of it, and the environments no workspace is
 * known for as one row.
 */
export class RankWorkspaces extends Query.Service<RankWorkspaces>()(
  "usage/RankWorkspaces",
  {
    args: {
      window: UsageWindow,
      /** A meter's name: `requests`, `failed`. */
      rank: Schema.String,
      limit: Schema.Int,
    },
    success: OperatorWorkspacesUsage,
    error: Failure.Failure,
    staleTime: "30 seconds",
    refetchInterval: "1 minute",
    tags: [UsageTag, DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ window, rank, limit }) =>
        api.usage
          .workspaces({ query: { window, rank, limit } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
