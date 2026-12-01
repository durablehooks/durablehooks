/**
 * One request, for its own screen: what arrived, which never changes, and
 * its verdict, which changes when it is checked again. What became of it
 * is its timeline's (`GetTimeline`).
 */
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { VerificationTag } from "./tags.ts";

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
