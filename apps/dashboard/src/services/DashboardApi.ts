/**
 * The management API as the dashboard calls it: the client derived from the
 * one contract in `@durablehooks/api`, the same one `dh` uses.
 *
 * The dashboard is served from the origin that passes `/v1` on to the API
 * Worker, so the browser sends the session cookie itself and there is no
 * token to keep.
 */
import { Api } from "@durablehooks/api/Api";
import { Context, Effect, Layer } from "effect";
import { HttpApiClient } from "effect/http-api";

const make = Effect.suspend(() =>
  HttpApiClient.make(Api, { baseUrl: globalThis.location.origin }),
);

export class DashboardApi extends Context.Service<
  DashboardApi,
  Effect.Success<typeof make>
>()("@durablehooks/dashboard/DashboardApi") {
  static readonly layer = Layer.effect(DashboardApi, make);
}
