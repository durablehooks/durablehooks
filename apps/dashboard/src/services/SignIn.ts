/**
 * The sign-in system's own endpoints, under `/api/auth` on this origin:
 * who is signed in, signing in, up and out, and approving a code for
 * `dh login`. They are Better Auth's, not part of the API contract, so
 * their answers are decoded here with the few fields the dashboard reads.
 */
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

/** The person a session belongs to. */
export const Person = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
});
export type Person = typeof Person.Type;

/** The sign-in system said no, or nothing answered (`status` 0). */
export class SignInRefused extends Schema.TaggedError<SignInRefused>()(
  "SignInRefused",
  {
    status: Schema.Int,
    /** The sign-in system's own words, when it gave any. */
    message: Schema.NullOr(Schema.String),
    /** Its short name for what went wrong, such as `expired_token`. */
    code: Schema.NullOr(Schema.String),
  },
) {}

const Session = Schema.NullOr(Schema.Struct({ user: Person }));
const WithUser = Schema.Struct({ user: Person });

/** What a refusal's body may carry. Each endpoint uses some of these. */
const Refusal = Schema.Struct({
  message: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  error_description: Schema.optional(Schema.String),
});

/** A code as the sign-in system holds it. */
const DeviceCode = Schema.Struct({
  status: Schema.String,
  /** Named only to the account the code was claimed for. */
  client_id: Schema.optional(Schema.NullOr(Schema.String)),
});
export type DeviceCode = typeof DeviceCode.Type;

/** A refusal whose body could not be read says nothing. */
const nothingSaid: typeof Refusal.Type = {};

const unreachable = new SignInRefused({ status: 0, message: null, code: null });

export class SignIn extends Context.Service<
  SignIn,
  {
    /** Who is signed in on this browser, if anyone. */
    readonly session: Effect.Effect<Option.Option<Person>, SignInRefused>;
    readonly signIn: (input: {
      readonly email: string;
      readonly password: Redacted.Redacted;
    }) => Effect.Effect<Person, SignInRefused>;
    readonly signUp: (input: {
      readonly name: string;
      readonly email: string;
      readonly password: Redacted.Redacted;
    }) => Effect.Effect<Person, SignInRefused>;
    readonly signOut: Effect.Effect<void, SignInRefused>;
    /**
     * Claims a code for the signed-in account and says where it stands. The
     * sign-in system allows this a few times per code, so it is asked once.
     */
    readonly deviceCode: (
      userCode: string,
    ) => Effect.Effect<DeviceCode, SignInRefused>;
    /** Signs the waiting CLI in, or refuses it. */
    readonly decide: (
      userCode: string,
      decision: "approve" | "deny",
    ) => Effect.Effect<void, SignInRefused>;
  }
>()("@durablehooks/dashboard/SignIn") {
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

      /** The answer decoded when it is a success, and the refusal when not. */
      const answer =
        <S extends Schema.Top>(schema: S) =>
        (response: HttpClientResponse.HttpClientResponse) =>
          response.status >= 200 && response.status < 300
            ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                Effect.mapError(() => unreachable),
              )
            : HttpClientResponse.schemaBodyJson(Refusal)(response).pipe(
                Effect.orElseSucceed(() => nothingSaid),
                Effect.flatMap((body) =>
                  Effect.fail(
                    new SignInRefused({
                      status: response.status,
                      message: body.message ?? body.error_description ?? null,
                      code: body.code ?? body.error ?? null,
                    }),
                  ),
                ),
              );

      const send = <S extends Schema.Top>(
        request: HttpClientRequest.HttpClientRequest,
        schema: S,
      ) =>
        client.execute(request).pipe(
          Effect.mapError(() => unreachable),
          Effect.flatMap(answer(schema)),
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
        signUp: ({ name, email, password }) =>
          post(
            "/sign-up/email",
            { name, email, password: Redacted.value(password) },
            WithUser,
          ).pipe(Effect.map(({ user }) => user)),
        signOut: post("/sign-out", {}, Schema.Unknown).pipe(Effect.asVoid),
        deviceCode: (userCode) =>
          send(
            HttpClientRequest.get("/device").pipe(
              HttpClientRequest.setUrlParam("user_code", userCode),
            ),
            DeviceCode,
          ),
        decide: (userCode, decision) =>
          post(`/device/${decision}`, { userCode }, Schema.Unknown).pipe(
            Effect.asVoid,
          ),
      });
    }),
  );
}
