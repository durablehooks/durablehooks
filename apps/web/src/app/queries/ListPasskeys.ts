/**
 * The signed-in person's own passkeys, from the sign-in system
 * (`/api/auth/passkey/list-user-passkeys`), for Settings. Adding,
 * renaming and removing one reads them again.
 */
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { Passkey } from "../domain/Passkey.ts";
import { Failure } from "../services/Failure.ts";
import { SignIn } from "../services/SignIn.ts";
import { PasskeysTag } from "./tags.ts";

export class ListPasskeys extends Query.Service<ListPasskeys>()(
  "passkeys/ListPasskeys",
  {
    success: Schema.Array(Passkey),
    error: Failure,
    staleTime: "30 seconds",
    tags: [PasskeysTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.passkeys.pipe(
          Effect.mapError((refused) =>
            refused.status === 401
              ? new Failure({
                  reason: "signed-out",
                  message: "Your session has ended. Sign in again.",
                })
              : new Failure({
                  reason: "unreachable",
                  message:
                    "Your passkeys could not be read. Try again in a moment.",
                }),
          ),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}
