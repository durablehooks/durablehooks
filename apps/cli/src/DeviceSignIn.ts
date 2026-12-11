/**
 * Signing the CLI in through the browser, with OAuth device authorization
 * (RFC 8628). The CLI asks for a code, the person approves it on the API's
 * `/device` page, and the CLI, which has been asking all along, is given a
 * session token that the API accepts as a bearer token.
 *
 * These calls go to the sign-in system's own endpoints, which the API Worker
 * serves beside the management API, so they are plain HTTP calls rather
 * than the `HttpApi` client. None of them carries a cookie, so none needs
 * the `origin` header the sign-in system checks cookie requests by.
 */
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import { Clock, Duration, Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Unavailable from "./Unavailable.ts";

/** Signing in did not work, and the message says why. */
export class SignInError extends Schema.TaggedError<SignInError>()(
  "SignInError",
  { message: Schema.String },
) {}

/** What the API gives for a new sign-in: the code and where to approve it. */
export const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.Number,
});
export type DeviceCode = typeof DeviceCode.Type;

const Granted = Schema.Struct({ access_token: Schema.String });

/** An OAuth error, as RFC 8628 has the token endpoint answer with. */
const Refused = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optionalKey(Schema.String),
});

const Account = Schema.Struct({
  user: Schema.Struct({ email: Schema.String }),
});

const decodeCode = Schema.decodeUnknownOption(DeviceCode);
const decodeGranted = Schema.decodeUnknownOption(Granted);
const decodeRefused = Schema.decodeUnknownOption(Refused);
const decodeAccount = Schema.decodeUnknownOption(Account);

/** How a code is shown, so it reads the same here and on the page. */
export const formatCode = (code: string): string =>
  code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

const unreachable = (apiUrl: string) =>
  new SignInError({ message: `Nothing answered at ${apiUrl}.` });

/**
 * Sends one request and reads its JSON, which may be absent. A request that
 * is safe to send twice is sent again after a 503 (`Unavailable.ts`); the
 * token endpoint is not, because the loop that polls it asks again anyway.
 */
const send = Effect.fnUntraced(function* (
  apiUrl: string,
  request: HttpClientRequest.HttpClientRequest,
  options: { readonly repeatable: boolean },
) {
  const client = yield* HttpClient.HttpClient;
  const execute = client.execute(request);
  const response = yield* (
    options.repeatable ? Unavailable.whileUnavailable(execute) : execute
  ).pipe(Effect.mapError(() => unreachable(apiUrl)));
  const json: unknown = yield* response.json.pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json,
  };
});

const authUrl = (apiUrl: string, path: string) => `${apiUrl}/api/auth${path}`;

const unexpected = (status: number, json: unknown) =>
  new SignInError({
    message: Option.match(decodeRefused(json), {
      onNone: () => `The API answered ${status}.`,
      onSome: (refused) => refused.error_description ?? refused.error,
    }),
  });

/** Asks the API for a new code to approve. */
export const requestCode = Effect.fn("DeviceSignIn.requestCode")(function* (
  apiUrl: string,
) {
  const answer = yield* send(
    apiUrl,
    HttpClientRequest.post(authUrl(apiUrl, "/device/code")).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        client_id: DeviceAuthorization.clientId,
      }),
    ),
    // A second code, if the first was made after all, is never used and
    // expires.
    { repeatable: true },
  );
  const code = decodeCode(answer.json);
  if (answer.ok && Option.isSome(code)) {
    return code.value;
  }
  return yield* unexpected(answer.status, answer.json);
});

const expired = new SignInError({
  message: "The code expired. Run dh login again.",
});

/**
 * The least `dh` waits between two asks, whatever the API says. A local
 * stack under test says none (`DURABLEHOOKS_DEVICE_POLL_SECONDS=0`), so
 * `dh login` hears of an approval at once; asking in a spin would only
 * load it.
 */
const shortestInterval = Duration.millis(100);

/**
 * Asks, at the interval the API gave, whether the code has been approved,
 * and gives the session token once it has. It waits longer when the API
 * says `slow_down`, and stops when the code has expired.
 */
export const awaitApproval = Effect.fn("DeviceSignIn.awaitApproval")(function* (
  apiUrl: string,
  code: DeviceCode,
) {
  const deadline =
    (yield* Clock.currentTimeMillis) +
    Duration.toMillis(Duration.seconds(code.expires_in));
  let interval = Duration.max(
    Duration.seconds(code.interval),
    shortestInterval,
  );

  while (true) {
    yield* Effect.sleep(interval);
    if ((yield* Clock.currentTimeMillis) >= deadline) {
      return yield* expired;
    }
    const answer = yield* send(
      apiUrl,
      HttpClientRequest.post(authUrl(apiUrl, "/device/token")).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: code.device_code,
          client_id: DeviceAuthorization.clientId,
        }),
      ),
      { repeatable: false },
    );
    const granted = decodeGranted(answer.json);
    if (answer.ok && Option.isSome(granted)) {
      return Redacted.make(granted.value.access_token);
    }
    // The API could not answer this time, such as when its database was
    // busy: nothing about the code has changed, so ask again next interval.
    if (answer.status >= 500) {
      continue;
    }
    const refused = Option.map(decodeRefused(answer.json), (r) => r.error);
    switch (Option.getOrUndefined(refused)) {
      case "authorization_pending":
        continue;
      case "slow_down":
        // RFC 8628, section 3.5: wait five seconds longer from now on.
        interval = Duration.sum(interval, Duration.seconds(5));
        continue;
      case "access_denied":
        return yield* new SignInError({
          message: "Login denied in the browser. Nothing stored.",
        });
      case "expired_token":
        return yield* expired;
      default:
        return yield* unexpected(answer.status, answer.json);
    }
  }
});

const withToken = (token: Redacted.Redacted) =>
  HttpClientRequest.bearerToken(Redacted.value(token));

/** The address of the account a session token belongs to. */
export const accountOf = Effect.fn("DeviceSignIn.accountOf")(function* (
  apiUrl: string,
  token: Redacted.Redacted,
) {
  const answer = yield* send(
    apiUrl,
    HttpClientRequest.get(authUrl(apiUrl, "/get-session")).pipe(
      withToken(token),
    ),
    { repeatable: true },
  );
  const account = decodeAccount(answer.json);
  if (answer.ok && Option.isSome(account)) {
    return account.value.user.email;
  }
  return yield* new SignInError({
    message: "The API did not accept the session it had just given.",
  });
});

/**
 * Ends a session on the server. `false` if that did not work; the caller
 * forgets the session either way.
 */
export const signOut = (apiUrl: string, token: Redacted.Redacted) =>
  send(
    apiUrl,
    HttpClientRequest.post(authUrl(apiUrl, "/sign-out")).pipe(
      withToken(token),
      HttpClientRequest.bodyJsonUnsafe({}),
    ),
    // Ending a session that has ended already changes nothing.
    { repeatable: true },
  ).pipe(
    Effect.map((answer) => answer.ok),
    Effect.catch(() => Effect.succeed(false)),
  );
