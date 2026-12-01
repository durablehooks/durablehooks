/**
 * How this deployment signs people in (`GET /v1/sign-in`), asked by the
 * way in before anyone is signed in: whether it sends mail, and so offers
 * codes that confirm an address and reset a password. A deployment's
 * answer changes only when it is deployed again.
 */
import { SignInMethods } from "@durablehooks/api/Api";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { SignInMethodsTag } from "./tags.ts";

export class GetSignInMethods extends Query.Service<GetSignInMethods>()(
  "session/GetSignInMethods",
  {
    success: SignInMethods,
    error: Failure.Failure,
    staleTime: "Infinity",
    tags: [SignInMethodsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.signIn.methods().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
