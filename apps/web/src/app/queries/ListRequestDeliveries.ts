/**
 * Every delivery one request was given, oldest first, for Get started's
 * examples: the request on screen is the newest of the source `hello`, and
 * the environment's newest delivery can be another request's, so its own
 * deliveries are read by its ID. The API answers with each one's attempts;
 * only the deliveries are kept.
 */
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag } from "./tags.ts";

/**
 * One request's deliveries. Read again with the environment's lists of
 * deliveries (`DeliveriesTag`), which is when one of them can change.
 */
export class ListRequestDeliveries extends Query.Service<ListRequestDeliveries>()(
  "requests/ListRequestDeliveries",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    success: Schema.Array(Delivery),
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.requests.deliveries({ params }).pipe(
          Effect.map((details) => details.map((detail) => detail.delivery)),
          Effect.mapError(Failure.from),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
