/**
 * The sign-in endpoints the admin Worker passes on, under `/api/auth` on
 * its own origin: sign in with an address and a password, sign out, read
 * the session, and, on a deployment that offers passkeys, the two calls of
 * a passkey sign-in (a challenge, and the browser's answer to it). Nothing
 * else of the sign-in system exists there, so this has nothing else: no
 * account is made here, and no passkey added.
 *
 * They are Better Auth's, not part of the admin contract, so their answers
 * are decoded here with the few fields the control plane reads.
 */
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { Assertion, RequestOptions } from "./WebAuthn.ts";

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

/**
 * A passkey sign-in refused, with what the sign-in system said of why: its
 * short name for it (`code`) and how long to wait (`retryAfter`). A
 * passkey that is not an operator's is answered as one that could not be
 * verified, so this says nothing of who is one.
 */
export class PasskeyRefused extends Schema.TaggedError<PasskeyRefused>()(
  "PasskeyRefused",
  {
    status: Schema.Int,
    code: Schema.NullOr(Schema.String),
    retryAfter: Schema.NullOr(Schema.Number),
  },
) {}

const Refusal = Schema.Struct({ code: Schema.optional(Schema.String) });

/**
 * A ceremony's options, kept whole and handed to the browser as they came:
 * the browser checks them, and this checks only that there is a challenge.
 */
const Options = Schema.StructWithRest(
  Schema.Struct({ challenge: Schema.String }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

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
    /** Asks for a challenge to sign in with a passkey: lasts five minutes. */
    readonly passkeyChallenge: Effect.Effect<RequestOptions, PasskeyRefused>;
    /** Signs in with a passkey's answer to the challenge. */
    readonly passkeySignIn: (
      answer: Assertion,
    ) => Effect.Effect<void, PasskeyRefused>;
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

      /** A passkey's call: its refusal read, as the password's is not. */
      const passkey = (request: HttpClientRequest.HttpClientRequest) =>
        client.execute(request).pipe(
          Effect.mapError(
            () =>
              new PasskeyRefused({ status: 0, code: null, retryAfter: null }),
          ),
          Effect.flatMap((response) =>
            response.status >= 200 && response.status < 300
              ? Effect.succeed(response)
              : HttpClientResponse.schemaBodyJson(Refusal)(response).pipe(
                  Effect.orElseSucceed(() => ({ code: undefined })),
                  Effect.flatMap((body) => {
                    const wait = response.headers["retry-after"];
                    return Effect.fail(
                      new PasskeyRefused({
                        status: response.status,
                        code: body.code ?? null,
                        retryAfter:
                          wait !== undefined && /^\s*\d+\s*$/.test(wait)
                            ? Number(wait)
                            : null,
                      }),
                    );
                  }),
                ),
          ),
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
        passkeyChallenge: passkey(
          HttpClientRequest.get("/passkey/generate-authenticate-options"),
        ).pipe(
          Effect.flatMap((response) =>
            HttpClientResponse.schemaBodyJson(Options)(response).pipe(
              Effect.mapError(
                () =>
                  new PasskeyRefused({
                    status: 0,
                    code: null,
                    retryAfter: null,
                  }),
              ),
            ),
          ),
          // Passed to the browser as the sign-in system gave them, typed as
          // the browser library takes them.
          Effect.map((options) => options as unknown as RequestOptions),
        ),
        passkeySignIn: (answer) =>
          passkey(
            HttpClientRequest.post("/passkey/verify-authentication").pipe(
              HttpClientRequest.bodyJsonUnsafe({ response: answer }),
            ),
          ).pipe(Effect.asVoid),
      });
    }),
  );
}
