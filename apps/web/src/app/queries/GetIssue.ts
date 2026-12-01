/** One issue, as the panel beside the Issues list shows it. */
import { Issue } from "@durablehooks/delivery/domain/Issue";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { IssuesTag } from "./tags.ts";

/** One issue. Read again whenever the issues are. */
export class GetIssue extends Query.Service<GetIssue>()("issues/GetIssue", {
  args: { environmentId: EnvironmentId, issueId: IssueId },
  success: Issue,
  error: Failure.Failure,
  staleTime: "3 seconds",
  refetchInterval: WatchRules.safetyRead,
  tags: [IssuesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, issueId }) =>
        api.issues
          .get({ params: { environmentId, issueId } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
