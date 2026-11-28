/**
 * Sign-in, by Better Auth on the control database.
 *
 * Accounts are email and password. Sign-up is closed: only an address on
 * the allowlist can create an account, and the allowlist is deployment
 * configuration (`DURABLEHOOKS_SIGNUP_ALLOWLIST`, addresses separated by
 * commas), so no address is ever written in this repository. With the
 * variable unset, nobody can sign up.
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
 * is its own. Sessions last 30 days and each day of use extends them, so a
 * terminal that is used stays signed in.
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
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as RetryingD1 from "@durablehooks/d1/RetryingD1";
import { RuntimeContext } from "alchemy";
import { APIError } from "better-auth/api";
import { bearer, deviceAuthorization, organization } from "better-auth/plugins";
import { Config, Context, Effect, Layer, Option } from "effect";
import { webOrigin } from "./WebOrigin.ts";

/** Where Better Auth's own endpoints are served. */
export const basePath = "/api/auth";

const allowlist = Config.String("DURABLEHOOKS_SIGNUP_ALLOWLIST").pipe(
  Config.withDefault(""),
  Config.map(
    (text) =>
      new Set(
        text
          .split(",")
          .map((address) => address.trim().toLowerCase())
          .filter((address) => address !== ""),
      ),
  ),
);

const make = Effect.gen(function* () {
  const allowed = yield* allowlist;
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
    // Exactly the web Worker's origin, as the stack bound it: nothing a
    // request carries can add to it.
    trustedOrigins: Option.toArray(yield* webOrigin),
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
          before: (user) => {
            if (!allowed.has(user.email.toLowerCase())) {
              throw new APIError("FORBIDDEN", {
                message: "Sign-up is closed.",
              });
            }
            return Promise.resolve({ data: user });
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
