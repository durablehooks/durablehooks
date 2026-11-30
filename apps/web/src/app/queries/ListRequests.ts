/**
 * A page of an environment's requests, narrowed as the address says, for
 * the Requests screen. It also sets the page size every list shares.
 */
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { RequestPage } from "@durablehooks/delivery/application/RequestPage";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { DateTime, Effect, Layer, Schema } from "effect";
import * as Since from "../domain/Since.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { DeliveriesTag } from "./tags.ts";

/** How many rows a page of a list shows. */
export const pageSize = 25;

/**
 * One page of an environment's requests, newest first. Read again when
 * the environment says something changed (`services/Watcher.ts`), so new
 * webhooks appear as they arrive.
 */
export class ListRequests extends Query.Service<ListRequests>()(
  "requests/ListRequests",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.optional(Schema.String),
      deliveries: Schema.optional(DeliveriesFilter),
      since: Since.Since,
      before: Schema.optional(RequestId),
      limit: Schema.optional(Schema.Int),
    },
    success: RequestPage,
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
          api.requests.list({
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
