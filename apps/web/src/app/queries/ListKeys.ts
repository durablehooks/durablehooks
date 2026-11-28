/**
 * An environment's API keys, as Settings lists them. Tagged, so issuing or
 * revoking one reads the list again.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { ApiKey } from "@durablehooks/tenancy/domain/ApiKey";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { KeysTag } from "./tags.ts";

/** An environment's API keys, revoked ones included. */
export class ListKeys extends Query.Service<ListKeys>()("keys/ListKeys", {
  args: { environmentId: EnvironmentId },
  success: Schema.Array(ApiKey),
  error: Failure.Failure,
  staleTime: "30 seconds",
  tags: [KeysTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.keys.list({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
