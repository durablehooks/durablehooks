/**
 * Whether a `dh login` code can be approved by the person looking, and if
 * not, why not, in words. Asked once per code and never again: the
 * sign-in system allows only a few looks at each (Better Auth rate-limits
 * `GET /api/auth/device`), so it is never stale and never polled.
 */
import { Query, UiSchema } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { SignIn, type SignInRefused } from "../services/SignIn.ts";

const again = "Run dh login again in your terminal for a new code.";

/** What is wrong with a code, in words. */
export const Trouble = Schema.Struct({
  title: Schema.String,
  text: Schema.String,
});
export type Trouble = typeof Trouble.Type;

/** Why the sign-in system refused a code, or a decision on one, in words. */
export const troubleWith = (error: SignInRefused): Trouble => {
  if (error.status === 0) {
    return {
      title: "Durablehooks could not be reached",
      text: "Check your connection, then reload this page.",
    };
  }
  if (error.status === 429) {
    return { title: "Too many tries for this code", text: again };
  }
  if (error.code === "expired_token") {
    return {
      title: "This code has expired",
      text: `A code lasts 10 minutes. ${again}`,
    };
  }
  if (/already processed/i.test(error.message ?? "")) {
    return { title: "This code has already been used", text: again };
  }
  return {
    title: "This code is not valid",
    text: `Check it against the code in your terminal. ${again}`,
  };
};

/** A code that can be approved, or why it cannot. */
export const Review = UiSchema.TaggedEnum({
  Ready: {},
  Refused: { trouble: Trouble },
});

/**
 * Claims a code for the signed-in account and says whether it can be
 * approved. Asked once per code and never again: the sign-in system allows
 * only a few looks at each.
 */
export class ReviewCode extends Query.Service<ReviewCode>()(
  "device/ReviewCode",
  {
    args: { code: Schema.String },
    success: Review,
    staleTime: "Infinity",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ code }) =>
        signIn.deviceCode(code).pipe(
          Effect.map((found) => {
            if (found.status !== "pending") {
              return Review.Refused({
                trouble: {
                  title: "This code has already been used",
                  text: again,
                },
              });
            }
            // The client is named only to the account the code was claimed
            // for, so its absence means someone else got here first.
            if (found.client_id === undefined || found.client_id === null) {
              return Review.Refused({
                trouble: {
                  title: "Another account is approving this code",
                  text: `Someone else opened it while signed in. ${again}`,
                },
              });
            }
            return Review.Ready();
          }),
          Effect.catch((error) =>
            Effect.succeed(Review.Refused({ trouble: troubleWith(error) })),
          ),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}
