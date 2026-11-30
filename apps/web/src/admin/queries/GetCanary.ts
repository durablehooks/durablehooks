import { CanaryReading } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { CanaryTag } from "./tags.ts";

/**
 * The canary's report: every scenario over the last 24 hours, or `null`
 * when this deployment has no canary. It is a status page, so it is read
 * again every minute while it is shown.
 */
export class GetCanary extends Query.Service<GetCanary>()("canary/GetCanary", {
  args: {},
  success: CanaryReading,
  error: Failure.Failure,
  staleTime: "10 seconds",
  refetchInterval: "1 minute",
  tags: [CanaryTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.canary.report().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
