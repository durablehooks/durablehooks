/**
 * A page of an environment's issues, narrowed to a state, with how many
 * are live: for the Issues screen, the sidebar's badge and the Overview's
 * banners, which read the same entry (`live`, a page of a hundred).
 */
import {
  IssueFilter,
  IssuePage,
} from "@durablehooks/delivery/application/IssuePage";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { pageSize } from "./ListRequests.ts";
import { IssuesTag } from "./tags.ts";

/**
 * The entry the sidebar and the Overview read: every live issue (there
 * are few: one per destination and kind of failure), so the badge's count
 * and a banner's issue come from one read.
 */
export const liveArgs = (environmentId: EnvironmentId) => ({
  environmentId,
  state: "live" as const,
  limit: 100,
});

/**
 * One page of an environment's issues, the newest opened first. Read again
 * when the environment says an issue changed, or an attempt was recorded
 * (`services/Watcher.ts`).
 */
export class ListIssues extends Query.Service<ListIssues>()(
  "issues/ListIssues",
  {
    args: {
      environmentId: EnvironmentId,
      state: Schema.optional(IssueFilter),
      before: Schema.optional(IssueId),
      limit: Schema.optional(Schema.Int),
    },
    success: IssuePage,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [IssuesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, limit, ...narrowed }) =>
        api.issues
          .list({
            params: { environmentId },
            query: { ...narrowed, limit: limit ?? pageSize },
          })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
