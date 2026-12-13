/**
 * A page of an environment's deliveries, narrowed as the address says, for
 * the Deliveries screen and Overview's list of what failed.
 */
import { Direction } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveryPage } from "@durablehooks/delivery/application/DeliveryPage";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { DateTime, Effect, Layer, Schema } from "effect";
import * as Since from "../domain/Since.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { pageSize } from "./ListRequests.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { DeliveriesTag } from "./tags.ts";

/**
 * One page of an environment's deliveries, newest first. Read again when
 * the environment says something changed (`services/Watcher.ts`).
 */
export class ListDeliveries extends Query.Service<ListDeliveries>()(
  "deliveries/ListDeliveries",
  {
    args: {
      environmentId: EnvironmentId,
      status: Schema.optional(DeliveryStatus),
      direction: Schema.optional(Direction),
      destination: Schema.optional(Schema.String),
      since: Since.Since,
      before: Schema.optional(DeliveryId),
      limit: Schema.optional(Schema.Int),
    },
    success: DeliveryPage,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, since, limit, ...narrowed }) =>
        Effect.flatMap(DateTime.now, (now) =>
          api.deliveries.list({
            params: { environmentId },
            query: {
              ...narrowed,
              limit: limit ?? pageSize,
              since: Since.start(since, now),
            },
          }),
        ).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
