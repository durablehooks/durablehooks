/**
 * A page of an environment's requests, narrowed as the address says, for
 * the Requests screen, each with its verdict: a check again changes it, so
 * it carries `VerificationTag` too. It also sets the page size every list shares.
 *
 * With `columns`, the paths the address names (`domain/Columns.ts`), each
 * row also carries the value at each in its body, as the API's `fields`.
 * With `q`, a search of bodies and headers, the page holds only what it
 * matched and says how far the search went (`searched`); a search the API
 * cannot read fails as `refused`, with its words.
 */
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { RequestListPage } from "@durablehooks/api/Verdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { DateTime, Effect, Layer, Schema } from "effect";
import * as Columns from "../domain/Columns.ts";
import * as Since from "../domain/Since.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { DeliveriesTag, VerificationTag } from "./tags.ts";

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
      origin: Schema.optional(RequestOrigin),
      deliveries: Schema.optional(DeliveriesFilter),
      verification: Schema.optional(VerificationFilter),
      since: Since.Since,
      before: Schema.optional(RequestId),
      limit: Schema.optional(Schema.Int),
      /** The paths shown as columns, as the address has them. */
      columns: Schema.optional(Schema.String),
      /** A search, as the address has it. */
      q: Schema.optional(Schema.String),
    },
    success: RequestListPage,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag, VerificationTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, since, limit, columns, q, ...narrowed }) =>
        Effect.flatMap(DateTime.now, (now) =>
          api.requests.list({
            params: { environmentId },
            query: {
              ...narrowed,
              limit: limit ?? pageSize,
              since: Since.start(since, now),
              fields: Columns.inAddress(Columns.chosen(columns)),
              q: q === undefined || q.trim() === "" ? undefined : q,
            },
          }),
        ).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
