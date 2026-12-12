/**
 * The fast browser: a person at the `/device` page, played over plain HTTP
 * with a cookie jar, making the same calls the page's script makes. Use
 * `BrowserJourney.ts` where the page itself is what is being tested.
 *
 * Every call sends the page's own origin, as a browser does: the sign-in
 * system refuses a state-changing request without one.
 */
import { Effect, Schema } from "effect";
import * as Mailbox from "./Mailbox.ts";
import {
  Cookies,
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export interface Browser {
  readonly signUp: (account: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  }) => Effect.Effect<Answer>;
  readonly signIn: (account: {
    readonly email: string;
    readonly password: string;
  }) => Effect.Effect<Answer>;
  /**
   * Enters the code mailed to an address with the password the account is
   * to have, which confirms it and signs the person in, as the page's
   * "Check your email" does.
   */
  readonly confirmEmail: (input: {
    readonly email: string;
    readonly code: string;
    readonly password: string;
  }) => Effect.Effect<Answer>;
  /** Asks for a code to set a new password. */
  readonly requestPasswordReset: (email: string) => Effect.Effect<Answer>;
  /** Sets a new password with the code mailed for it. */
  readonly resetPassword: (input: {
    readonly email: string;
    readonly code: string;
    readonly password: string;
  }) => Effect.Effect<Answer>;
  /** Opens a code for this account, as the page does once signed in. */
  readonly claim: (userCode: string) => Effect.Effect<Answer>;
  readonly approve: (userCode: string) => Effect.Effect<Answer>;
  readonly deny: (userCode: string) => Effect.Effect<Answer>;
  readonly page: (
    path: string,
  ) => Effect.Effect<{ readonly status: number; readonly html: string }>;
}

/** What a code looks like to the account that opened it. */
export const Claimed = Schema.Struct({
  status: Schema.String,
  client_id: Schema.optionalKey(Schema.String),
});

export const make = (apiUrl: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const cookies = new Map<string, string>();

    const keep = (response: HttpClientResponse.HttpClientResponse) => {
      for (const [name, value] of Object.entries(
        Cookies.toRecord(response.cookies),
      )) {
        cookies.set(name, value);
      }
    };

    const send = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(
          request.pipe(
            HttpClientRequest.setHeader("origin", apiUrl),
            HttpClientRequest.setHeader(
              "cookie",
              [...cookies]
                .map(([name, value]) => `${name}=${value}`)
                .join("; "),
            ),
          ),
        )
        .pipe(
          Effect.tap((response) => Effect.sync(() => keep(response))),
          Effect.flatMap((response) =>
            Effect.map(response.text, (text): Answer => {
              let body: unknown = text;
              try {
                body = JSON.parse(text);
              } catch {
                // Not JSON: keep the text.
              }
              return { status: response.status, body };
            }),
          ),
          Effect.orDie,
        );

    const post = (path: string, body: object) =>
      send(
        HttpClientRequest.post(`${apiUrl}${path}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      );

    const browser: Browser = {
      signUp: (account) => post("/api/auth/sign-up/email", account),
      signIn: (account) => post("/api/auth/sign-in/email", account),
      confirmEmail: ({ email, code, password }) =>
        post("/api/auth/email-otp/verify-email", {
          email,
          otp: code,
          password,
        }),
      requestPasswordReset: (email) =>
        post("/api/auth/email-otp/request-password-reset", { email }),
      resetPassword: ({ email, code, password }) =>
        post("/api/auth/email-otp/reset-password", {
          email,
          otp: code,
          password,
        }),
      claim: (userCode) =>
        send(
          HttpClientRequest.get(
            `${apiUrl}/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
          ),
        ),
      approve: (userCode) => post("/api/auth/device/approve", { userCode }),
      deny: (userCode) => post("/api/auth/device/deny", { userCode }),
      page: (path) =>
        send(HttpClientRequest.get(`${apiUrl}${path}`)).pipe(
          Effect.map((answer) => ({
            status: answer.status,
            html: String(answer.body),
          })),
        ),
    };
    return browser;
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Signs up and enters the code mailed to the address, as a person does on
 * a stack that sends mail: the sign-up gives no session, the code does.
 * Answers with the code's answer, which carries the session's token; a
 * sign-up that was refused is answered as it was.
 */
export const signUpConfirmed = (
  browser: Browser,
  account: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  },
) =>
  Effect.gen(function* () {
    const signedUp = yield* browser.signUp(account);
    if (signedUp.status !== 200) {
      return signedUp;
    }
    const code = yield* Mailbox.code(account.email, "confirm").pipe(
      Effect.orDie,
    );
    return yield* browser.confirmEmail({
      email: account.email,
      code,
      password: account.password,
    });
  });
