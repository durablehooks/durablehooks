import { Query } from "@effect/ui";
import { Effect, Layer, Option } from "effect";
import { Viewer } from "../domain/Viewer.ts";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { SignIn } from "../services/SignIn.ts";
import { SessionTag } from "./tags.ts";

/**
 * Who is looking at the control plane, asked of `GET /v1/operator`. Asked
 * once, and again when someone signs in or out. Signed out (401) and not an
 * operator (403) are answers, not failures.
 */
export class GetViewer extends Query.Service<GetViewer>()("session/GetViewer", {
  success: Viewer,
  error: Failure.Failure,
  staleTime: "Infinity",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      const signIn = yield* SignIn;
      return () =>
        api.operator.whoami().pipe(
          Effect.map((operator): Viewer => Viewer.Operator({ operator })),
          Effect.catchTag("Unauthorized", () =>
            Effect.succeed<Viewer>(Viewer.SignedOut()),
          ),
          Effect.catchTag("Forbidden", () =>
            // Which account it is, if the session says: the person may
            // have more than one.
            signIn.session.pipe(
              Effect.map(Option.map((account) => account.email)),
              Effect.orElseSucceed(() => Option.none<string>()),
              Effect.map((email): Viewer =>
                Viewer.NotOperator({ email: Option.getOrNull(email) }),
              ),
            ),
          ),
          Effect.mapError(Failure.from),
        );
    }),
  ).pipe(Layer.provide([AdminClient.layer, SignIn.layer]));
}
