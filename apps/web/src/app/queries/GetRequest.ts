import { DeliveryDetail } from "@durablehooks/delivery/application/Deliveries";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag } from "./tags.ts";

const args = { environmentId: EnvironmentId, requestId: RequestId };

/** One request, with its headers and body. It never changes. */
export class GetRequest extends Query.Service<GetRequest>()(
  "requests/GetRequest",
  {
    args,
    success: ReceivedRequest,
    error: Failure.Failure,
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.requests.get({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * The deliveries a request was given, each with its attempts. Read again
 * every few seconds for as long as one of them is still pending, which a
 * delivery waiting for a retry is.
 */
export class GetRequestDeliveries extends Query.Service<GetRequestDeliveries>()(
  "requests/GetRequestDeliveries",
  {
    args,
    success: Schema.Array(DeliveryDetail),
    error: Failure.Failure,
    staleTime: "2 seconds",
    refetchInterval: (result) =>
      AsyncResult.isSuccess(result) &&
      result.value.every(({ delivery }) => delivery.status !== "pending")
        ? undefined
        : "3 seconds",
    tags: [DeliveriesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.requests.deliveries({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
