/**
 * The control plane's API as its app calls it: the client derived from
 * `AdminApi`, the contract the admin Worker serves.
 *
 * The app is served from the admin Worker's own origin, and so is the API,
 * so the browser sends the operator's session cookie itself and there is no
 * token to keep. A request that changes something carries this origin as
 * `Origin`, as the Worker requires: a browser adds it to a same-origin POST.
 */
import { AdminApi } from "@durablehooks/api/AdminApi";
import { Context, Effect, Layer } from "effect";
import { HttpApiClient } from "effect/http-api";

const make = Effect.suspend(() =>
  HttpApiClient.make(AdminApi, { baseUrl: globalThis.location.origin }),
);

export class AdminClient extends Context.Service<
  AdminClient,
  Effect.Success<typeof make>
>()("@durablehooks/web/admin/AdminClient") {
  static readonly layer = Layer.effect(AdminClient, make);
}
