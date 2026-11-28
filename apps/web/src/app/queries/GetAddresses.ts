/**
 * Where the stack's parts are served, as the API says: the ingest origin
 * that every address a sender posts to begins with. The API is the one
 * source for it, for the dashboard and `dh` alike.
 */
import { Addresses } from "@durablehooks/api/Api";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

export class GetAddresses extends Query.Service<GetAddresses>()(
  "stack/GetAddresses",
  {
    success: Addresses,
    error: Failure.Failure,
    // A stack's addresses change only when it is deployed again.
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.addresses.get().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
