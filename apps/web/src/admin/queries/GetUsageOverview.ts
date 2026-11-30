import { OperatorUsageOverview } from "@durablehooks/api/AdminApi";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, UsageTag } from "./tags.ts";

/**
 * Every tenant at once over a window: the Overview. The ledger moves every
 * few minutes, so it is read again each minute while it is shown, and when
 * the directory changes, whose names and sizes it carries.
 */
export class GetUsageOverview extends Query.Service<GetUsageOverview>()(
  "usage/GetUsageOverview",
  {
    args: { window: UsageWindow },
    success: OperatorUsageOverview,
    error: Failure.Failure,
    staleTime: "30 seconds",
    refetchInterval: "1 minute",
    tags: [UsageTag, DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ window }) =>
        api.usage
          .overview({ query: { window } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
