/**
 * A request's timeline (docs/timeline.md): its stages and a lane per
 * delivery, worked out by the API. It changes as its deliveries do and when
 * it is checked again, and only for a change about this request: what the
 * environment pushes reads it again (`ReadAgain`) when a row names it
 * (`requestOwn`), not when another request's deliveries move, and it asks
 * on its own only once a minute, as a safety net, never every few seconds
 * (`WatchRules.safetyRead`).
 */
import { Timeline } from "@durablehooks/api/Timeline";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { RequestTag } from "./tags.ts";

export class GetTimeline extends Query.Service<GetTimeline>()(
  "requests/GetTimeline",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    success: Timeline,
    error: Failure.Failure,
    staleTime: "2 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [RequestTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.timeline.request({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * What reads the pages of `requests` again: each one's own timeline, by
 * its entry, or every request's (`RequestTag`). A tag is one name for
 * every request, so a request's own is its entry: a change about one
 * request reads that page, and no other request's. A check again is one
 * such change (its row names the request); a secret set or rolled changes
 * no request's timeline, so the timeline is not under `VerificationTag`.
 */
export const requestOwn = (
  environmentId: EnvironmentId,
  requests: WatchRules.Requests,
): ReadonlyArray<Query.Target> =>
  requests === "all"
    ? [RequestTag]
    : requests.map((requestId) =>
        GetTimeline.entry({ environmentId, requestId }),
      );
