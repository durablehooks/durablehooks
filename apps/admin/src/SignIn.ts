/**
 * How operators sign in on the admin origin: which of the sign-in system's
 * endpoints this Worker passes on to the API Worker, and what it answers a
 * sign-in it will not pass on.
 *
 * Exactly three are passed on: sign in with email and password, sign out,
 * and read the session. Nothing else under `/api/auth` exists here, so the
 * admin origin cannot create an account, a workspace or a device code.
 *
 * A sign-in for an address that is not an operator's is never passed on,
 * so a tenant never gets a session on this origin. It is answered exactly
 * as the sign-in system answers a wrong password (Better Auth's
 * `INVALID_EMAIL_OR_PASSWORD`, 401), so the door does not say who is an
 * operator. A body that is not JSON with an address is answered the same.
 *
 * A sign-in passed on carries every header of the request but its
 * `Authorization`, `cf-connecting-ip` among them, so the API Worker counts
 * it against the operator's own address, as it counts any sign-in
 * (`apps/api/src/Auth.ts`).
 */
import { Option, Schema } from "effect";

/** Where the sign-in system's endpoints are served, here as on the API. */
export const basePath = "/api/auth";

/** One of the three endpoints passed on. */
export type Route = "sign-in" | "sign-out" | "session";

const routes: ReadonlyArray<{
  readonly method: string;
  readonly path: string;
  readonly route: Route;
}> = [
  { method: "POST", path: `${basePath}/sign-in/email`, route: "sign-in" },
  { method: "POST", path: `${basePath}/sign-out`, route: "sign-out" },
  { method: "GET", path: `${basePath}/get-session`, route: "session" },
];

/** The endpoint a request is for, if it is one this origin passes on. */
export const route = (method: string, path: string): Option.Option<Route> =>
  Option.fromNullishOr(
    routes.find((entry) => entry.method === method && entry.path === path)
      ?.route,
  );

/** Whether a path is the sign-in system's, passed on or not. */
export const isSignInPath = (path: string): boolean =>
  path === basePath || path.startsWith(`${basePath}/`);

/** The path the session is read from, as the API Worker serves it. */
export const sessionPath = `${basePath}/get-session`;

/** The status and body Better Auth answers a wrong email or password with. */
export const wrongPassword = {
  status: 401,
  body: {
    message: "Invalid email or password",
    code: "INVALID_EMAIL_OR_PASSWORD",
  },
} as const;

const decodeSignIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ email: Schema.String })),
);

/** The address a sign-in's body gives, if it is JSON that gives one. */
export const emailOf = (body: string): Option.Option<string> =>
  Option.map(decodeSignIn(body), (decoded) => decoded.email);

/** A session as the sign-in system reads it, or `null` for none. */
export const Session = Schema.NullOr(
  Schema.Struct({
    user: Schema.Struct({ id: Schema.NonEmptyString, email: Schema.String }),
  }),
);

/** What a successful sign-in answers: the account it signed in to. */
export const SignedIn = Schema.Struct({
  user: Schema.Struct({ id: Schema.NonEmptyString }),
});
