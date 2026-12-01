/**
 * One attempt whole, read when it is chosen on a request's timeline: its
 * response with the headers it carried, and what we sent beside the
 * request's own headers, a signature described and never its value. An
 * attempt is a fact and never changes, so it is never read again.
 */
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

export class GetAttempt extends Query.Service<GetAttempt>()(
  "requests/GetAttempt",
  {
    args: {
      environmentId: EnvironmentId,
      deliveryId: DeliveryId,
      attemptId: AttemptId,
    },
    success: AttemptDetail,
    error: Failure.Failure,
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.timeline.attempt({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
