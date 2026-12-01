/**
 * One request, for its own screen: what arrived, which never changes, its
 * verdict, which changes when it is checked again, and its deliveries,
 * which do until each is settled.
 */
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { RequestTag, VerificationTag } from "./tags.ts";

const args = { environmentId: EnvironmentId, requestId: RequestId };

/**
 * One request, with its headers, body and verdict. What arrived never
 * changes; its verdict does when it is checked again, so it is read again
 * then (`VerificationTag`), and only then.
 */
export class GetRequest extends Query.Service<GetRequest>()(
  "requests/GetRequest",
  {
    args,
    success: RequestDetail,
    error: Failure.Failure,
    staleTime: "Infinity",
    tags: [VerificationTag],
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

type Deliveries = AsyncResult.AsyncResult<
  ReadonlyArray<DeliveryDetail>,
  Failure.Failure
>;

/** Every delivery is settled: nothing more will change. */
const settled = (result: Deliveries): boolean =>
  AsyncResult.isSuccess(result) &&
  result.value.every(({ delivery }) => delivery.status !== "pending");

/** The API answered, and said no: signed out, forbidden or not found. */
const refused = (result: Deliveries): boolean =>
  Option.match(AsyncResult.error(result), {
    onNone: () => false,
    onSome: (failure) => failure.reason !== "unreachable",
  });

/**
 * The deliveries a request was given, each with its attempts. Read again
 * when the environment says something changed about this request
 * (`services/Watcher.ts`, `requestOwn`), not when another request's
 * deliveries move, and on its own now and then for as long as one of
 * them is still pending,
 * which a delivery waiting for a retry is, but not once a read was refused
 * or found nothing: asking again would only be refused again. A read that
 * could not reach the API is tried again.
 */
export class GetRequestDeliveries extends Query.Service<GetRequestDeliveries>()(
  "requests/GetRequestDeliveries",
  {
    args,
    success: Schema.Array(DeliveryDetail),
    error: Failure.Failure,
    staleTime: "2 seconds",
    refetchInterval: (result) =>
      settled(result) || refused(result) ? undefined : WatchRules.safetyRead,
    tags: [RequestTag],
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

/**
 * What reads the pages of `requests` again: each one's own deliveries, by
 * its entry, or every request's (`RequestTag`). A tag is one name for
 * every request, so a request's own is its entry: a change about one
 * request reads that page, and no other request's.
 */
export const requestOwn = (
  environmentId: EnvironmentId,
  requests: WatchRules.Requests,
): ReadonlyArray<Query.Target> =>
  requests === "all"
    ? [RequestTag]
    : requests.map((requestId) =>
        GetRequestDeliveries.entry({ environmentId, requestId }),
      );
