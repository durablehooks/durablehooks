/** Refresh the aggregate alongside the rest of the usage ledger. */
import { OperatorGrowth } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

export class GetGrowth extends Query.Service<GetGrowth>()("usage/GetGrowth", {
  success: OperatorGrowth,
  error: Failure.Failure,
  staleTime: "30 seconds",
  refetchInterval: "1 minute",
  tags: [UsageTag, DirectoryTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.usage.growth().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
