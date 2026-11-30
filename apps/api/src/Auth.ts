/**
 * Sign-in, by Better Auth on the control database.
 *
 * Accounts are email and password. Sign-up is closed: only an allowed
 * address can create an account. An address is allowed if it is on the
 * deployment's optional list (`DURABLEHOOKS_SIGNUP_ALLOWLIST`, addresses
 * separated by commas, so no address is ever written in this repository,
 * decoded as `SignupPolicy`, so a malformed list stops the deploy), if an
 * operator added it in the control plane, which needs no deploy, or if it
 * is an operator's own. The last is how the first operator gets in: the
 * operators' list is the `DURABLEHOOKS_OPERATORS` secret in the account's
 * Secrets Store, bound here read-only as the admin Worker binds it
 * (`OperatorListSecret`), and read at most every 30 seconds. With no list
 * and nobody added, only an operator can sign up.
 *
 * An account an operator disabled is refused a new session, whatever
 * signs it in: a password, or `dh login`'s device flow, which both make
 * their session through Better Auth's `session.create.before` hook. The
 * control plane ends the sessions it already had, so nothing has to check
 * on every request. Better Auth keeps no session in a cookie here (it
 * caches one only when told to, or when it has no database), so a deleted
 * session stops working with the next request.
 *
 * Both questions are `SignInPolicy`'s, asked of the control database and
 * the operators' list from inside Better Auth's hooks. A database or a list
 * that cannot answer is a 503, the way a store that cannot answer is
 * reported below: never an open door.
 *
 * A workspace is a Better Auth organization. The bearer plugin lets a client
 * without cookies, such as the CLI, send its session token in the
 * `Authorization` header.
 *
 * The CLI signs in through the browser, with OAuth device authorization
 * (RFC 8628): `dh login` asks for a code, the person approves it in the
 * dashboard while signed in there, and the CLI is given a session of its
 * own.
 *
 * The dashboard is served from the web Worker's origin, which passes sign-in
 * requests on to this one. So that origin, which the stack gives this Worker
 * (`WebOrigin.ts`), is trusted here by name, and the session cookie it gets
 * is its own. The control plane's admin Worker passes on its operators'
 * sign-in the same way, from its own origin (`AdminOrigin.ts`), which is
 * trusted by name too. Sessions last 30 days and each day of use extends
 * them, so a terminal that is used stays signed in.
 *
 * Better Auth's base URL is this Worker's own address, as Alchemy binds it
 * (`Cloudflare.Worker.URL`), never one taken from a request. Left unset,
 * Better Auth would trust each request's own origin as well, and decide
 * whether cookies are `Secure` from `NODE_ENV` rather than from the
 * address it is served at.
 *
 * Better Auth's statements go through `RetryingD1`, as ours do, so a
 * statement that met a busy database is sent again. One that still cannot
 * run is thrown as an `APIError` 503: Better Auth passes an `APIError` on
 * through its own error handling and answers with its status, where any
 * other error becomes a 500 (or, on sign-up, a 422 that blames the caller).
 */
import { BetterAuth } from "@alchemy.run/better-auth";
import { CloudflareD1 } from "@alchemy.run/better-auth/CloudflareD1";
import { Database } from "@alchemy.run/better-auth/Database";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as runtime from "@cloudflare/workers-types";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as PeopleRepositoryD1 from "@durablehooks/d1/PeopleRepositoryD1";
import * as RetryingD1 from "@durablehooks/d1/RetryingD1";
import * as SignUpAllowlistRepositoryD1 from "@durablehooks/d1/SignUpAllowlistRepositoryD1";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import * as OperatorListSecret from "@durablehooks/secrets-store/OperatorListSecret";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Operators } from "@durablehooks/tenancy/application/Operators";
import { SignInPolicy } from "@durablehooks/tenancy/application/SignInPolicy";
import {
  SignupAllowlist,
  SignupPolicy,
} from "@durablehooks/tenancy/domain/SignupPolicy";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { RuntimeContext } from "alchemy";
import { APIError } from "better-auth/api";
import { bearer, deviceAuthorization, organization } from "better-auth/plugins";
import { Config, Context, Effect, Exit, Layer, Option } from "effect";
import { adminOrigin } from "./AdminOrigin.ts";
import { webOrigin } from "./WebOrigin.ts";

/** Where Better Auth's own endpoints are served. */
export const basePath = "/api/auth";

/**
 * The deployment's sign-up list, which it need not have. A list that does
 * not decode stops the deploy (`SignupAllowlist`); unset, nobody is on it.
 */
const allowlist = Config.schema(
  SignupAllowlist,
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
).pipe(Config.withDefault(SignupPolicy.closed));

const signUpClosed = () =>
  new APIError("FORBIDDEN", { message: "Sign-up is closed." });

const accountDisabled = () =>
  new APIError("FORBIDDEN", {
    code: "ACCOUNT_DISABLED",
    message: "This account is disabled.",
  });

const unavailable = (cause: unknown) =>
  new APIError(
    "SERVICE_UNAVAILABLE",
    {
      code: "SERVICE_UNAVAILABLE",
      message: "Sign-in could not be reached. Try again.",
      cause,
    },
    { "retry-after": "1" },
  );

/**
 * Asks the policy from inside a Better Auth hook, which is a promise outside
 * any fiber: the query runs in a scope of its own, which is all a statement
 * on the control database needs. Yes or no, or thrown as a 503.
 */
const ask = async (
  question: Effect.Effect<boolean, PersistenceError>,
): Promise<boolean> => {
  const exit = await Effect.runPromise(
    question.pipe(
      Effect.scoped,
      Effect.tapCause((cause) =>
        Effect.logError("the sign-in policy could not be read", cause),
      ),
      Effect.exit,
    ),
  );
  if (Exit.isFailure(exit)) {
    throw unavailable(exit.cause);
  }
  return exit.value;
};

const make = Effect.gen(function* () {
  const db = yield* ControlDatabaseResource.bind;
  // Bound where the Worker is built, so the list read from the secret is
  // kept between requests.
  const operatorList = yield* OperatorListSecret.bind;
  const policy = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* SignInPolicy;
    }),
    SignInPolicy.layer(yield* allowlist).pipe(
      Layer.provide([
        SignUpAllowlistRepositoryD1.layer,
        PeopleRepositoryD1.layer,
        Operators.layer.pipe(
          Layer.provide(Layer.succeed(OperatorList, operatorList)),
        ),
      ]),
      Layer.provide(Layer.succeed(ControlDatabase, db)),
    ),
  );
  // This Worker's own address, which Alchemy binds into it (`Worker.URL`):
  // its custom domain, else `workers.dev`, else the local server. Read
  // once, where the Worker is built; while the stack is planned there is
  // none, and nothing signs anyone in then.
  const self = yield* (yield* Cloudflare.Worker.URL).pipe(
    Effect.provide(RuntimeContext.phantom),
  );

  return yield* BetterAuth({
    basePath,
    // A fixed address, never one inferred from a request: Better Auth
    // trusts its own origin, decides from its scheme whether cookies are
    // `Secure`, and gives `dh login` the API's `/device` from it. Requests
    // the web Worker forwards keep the web origin as their own, which is
    // trusted below by name, and their cookies are set for the host the
    // browser asked.
    baseURL: typeof self === "string" && self !== "" ? self : undefined,
    // Exactly the web Worker's origin and the admin Worker's, as the stack
    // bound them: nothing a request carries can add to either.
    trustedOrigins: [
      ...Option.toArray(yield* webOrigin),
      ...Option.toArray(yield* adminOrigin),
    ],
    emailAndPassword: { enabled: true },
    // Better Auth compares the database's tables with what it expects
    // before it serves an endpoint, and keeps the answer on the instance.
    // Alchemy makes an instance per request, so the answer is never kept:
    // every request read the whole schema first, a dozen round trips to D1
    // that came to about 350 ms on `prod`. The tables are migrated when the
    // stack deploys (`CloudflareD1`), from these same options, so the check
    // has nothing to find.
    advanced: { database: { validateSchema: false } },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      // Each day a session is used, its 30 days start again.
      updateAge: 60 * 60 * 24,
    },
    plugins: [
      bearer(),
      organization(),
      deviceAuthorization({
        validateClient: (clientId) => clientId === DeviceAuthorization.clientId,
        expiresIn: "10m",
        interval: "2s",
        // Resolved against the base URL, which ends in `basePath`: a path
        // from the root replaces that, so the address given out is
        // `<origin>/device?user_code=...`, which the API Worker sends on to
        // the dashboard.
        verificationUri: DeviceAuthorization.pagePath,
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!(await ask(policy.mayCreateAccount(user.email)))) {
              throw signUpClosed();
            }
            return { data: user };
          },
        },
      },
      // Every way of signing in makes its session through here: the
      // password, and the device flow's token.
      session: {
        create: {
          before: async (session) => {
            if (
              !(await ask(policy.mayStartSession(UserId.make(session.userId))))
            ) {
              throw accountDisabled();
            }
            return { data: session };
          },
        },
      },
    },
  });
});

/**
 * The control database as Better Auth is given it: the binding
 * `CloudflareD1` gives, wrapped by `RetryingD1`. Deploy-time migrations are
 * `CloudflareD1`'s own, untouched: they go over D1's HTTP API, not this
 * binding.
 */
const controlDatabase = Layer.effect(
  Database,
  Effect.gen(function* () {
    const d1 = yield* Database;
    return Database.of({
      ...d1,
      runtime: Effect.map(d1.runtime, (binding) =>
        RetryingD1.wrap(binding as runtime.D1Database, {
          unavailable: (error) =>
            new APIError(
              "SERVICE_UNAVAILABLE",
              {
                code: "SERVICE_UNAVAILABLE",
                message: "Sign-in could not be reached. Try again.",
                cause: error,
              },
              { "retry-after": "1" },
            ),
        }),
      ),
    });
  }),
).pipe(Layer.provide(CloudflareD1(ControlDatabaseResource.Control)));

export class Auth extends Context.Service<Auth, Effect.Success<typeof make>>()(
  "@durablehooks/api-worker/Auth",
) {
  static readonly layer = Layer.effect(Auth, make).pipe(
    Layer.provide(controlDatabase),
  );
}
