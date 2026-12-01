/**
 * How operators may sign in here (`GET /v1/operator-sign-in`), asked by
 * the way in before anyone is signed in: whether a passkey can. A
 * deployment's answer changes only when it is deployed again. When it
 * cannot be read, the way in is the password alone, as it always was.
 */
import { OperatorSignInMethods } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";

export class GetOperatorSignIn extends Query.Service<GetOperatorSignIn>()(
  "session/GetOperatorSignIn",
  {
    success: OperatorSignInMethods,
    error: Failure.Failure,
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () =>
        api.operatorSignIn.methods().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
