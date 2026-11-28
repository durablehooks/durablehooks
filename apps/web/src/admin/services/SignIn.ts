/**
 * The three sign-in endpoints the admin Worker passes on, under
 * `/api/auth` on its own origin: sign in with an address and a password,
 * sign out, and read the session. Nothing else of the sign-in system
 * exists there, so this has nothing else: no account is made here.
 *
 * They are Better Auth's, not part of the admin contract, so their answers
 * are decoded here with the few fields the control plane reads.
 */
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** The account a session belongs to. */
export const Account = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
});
export type Account = typeof Account.Type;

/** The sign-in system said no, or nothing answered (`status` 0). */
export class SignInRefused extends Schema.TaggedError<SignInRefused>()(
  "SignInRefused",
  { status: Schema.Int },
) {}

const Session = Schema.NullOr(Schema.Struct({ user: Account }));
const WithUser = Schema.Struct({ user: Account });

const unreachable = new SignInRefused({ status: 0 });

export class SignIn extends Context.Service<
  SignIn,
  {
    /** Who is signed in on this browser, if anyone. */
    readonly session: Effect.Effect<Option.Option<Account>, SignInRefused>;
    readonly signIn: (input: {
      readonly email: string;
      readonly password: Redacted.Redacted;
    }) => Effect.Effect<Account, SignInRefused>;
    readonly signOut: Effect.Effect<void, SignInRefused>;
  }
>()("@durablehooks/web/admin/SignIn") {
  static readonly layer = Layer.effect(
    SignIn,
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(
          HttpClientRequest.prependUrl(
            `${globalThis.location.origin}/api/auth`,
          ),
        ),
      );

      const send = <S extends Schema.Top>(
        request: HttpClientRequest.HttpClientRequest,
        schema: S,
      ) =>
        client.execute(request).pipe(
          Effect.mapError(() => unreachable),
          Effect.flatMap((response) =>
            response.status >= 200 && response.status < 300
              ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                  Effect.mapError(() => unreachable),
                )
              : // What the refusal says is not read: a wrong password and an
                // address that is not an operator's are answered alike, and
                // the screen says one thing for both.
                Effect.fail(new SignInRefused({ status: response.status })),
          ),
        );

      const post = <S extends Schema.Top>(
        path: string,
        body: unknown,
        schema: S,
      ) =>
        send(
          HttpClientRequest.post(path).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
          schema,
        );

      return SignIn.of({
        session: send(HttpClientRequest.get("/get-session"), Session).pipe(
          Effect.map((session) =>
            Option.map(Option.fromNullishOr(session), ({ user }) => user),
          ),
        ),
        signIn: ({ email, password }) =>
          post(
            "/sign-in/email",
            { email, password: Redacted.value(password) },
            WithUser,
          ).pipe(Effect.map(({ user }) => user)),
        signOut: post("/sign-out", {}, Schema.Unknown).pipe(Effect.asVoid),
      });
    }),
  );
}
