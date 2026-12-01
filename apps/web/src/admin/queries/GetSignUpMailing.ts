/**
 * Whether letting an address sign up mails it a link to the dashboard's
 * sign-up (`GET /v1/sign-up/mail`): only on a deployment that sends mail.
 * The Sign-up screen offers to send that mail again only when it is so. A
 * deployment's answer changes only when it is deployed again.
 */
import { SignUpMailing } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";

export class GetSignUpMailing extends Query.Service<GetSignUpMailing>()(
  "signUp/GetSignUpMailing",
  {
    success: SignUpMailing,
    error: Failure.Failure,
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.signUp.mailing().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
