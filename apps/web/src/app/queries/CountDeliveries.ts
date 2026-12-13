import { Direction } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveryCount } from "@durablehooks/delivery/application/DeliveryCount";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { DateTime, Effect, Layer, Schema } from "effect";
import * as Since from "../domain/Since.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { DeliveriesTag } from "./tags.ts";

/**
 * How many of an environment's deliveries are in a state now, narrowed as
 * a list is, up to the API's cap: what a count beside a list of them says,
 * so it agrees with the list. Not the overview's counts, which are of what
 * happened in a window: a failed delivery replayed and delivered is no
 * longer counted here. Read again when the environment says something
 * changed (`services/Watcher.ts`), and after a replay.
 */
export class CountDeliveries extends Query.Service<CountDeliveries>()(
  "deliveries/CountDeliveries",
  {
    args: {
      environmentId: EnvironmentId,
      status: DeliveryStatus,
      direction: Schema.optional(Direction),
      destination: Schema.optional(Schema.String),
      since: Since.Since,
    },
    success: DeliveryCount,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, since, ...narrowed }) =>
        Effect.flatMap(DateTime.now, (now) =>
          api.deliveries.count({
            params: { environmentId },
            query: { ...narrowed, since: Since.start(since, now) },
          }),
        ).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
