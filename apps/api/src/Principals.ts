/**
 * Says who a request comes from: an API key's holder, a signed-in person (a
 * session cookie or a bearer session token), or, with sign-in off, anyone.
 *
 * `Authentication`, which every endpoint is behind, and the relay's upgrade,
 * which is served beside the `HttpApi` router, both ask here, so a
 * credential is read one way wherever it is sent (docs/relay.md, section 4).
 */
import { ServiceUnavailable, Unauthorized } from "@durablehooks/api/Api";
import * as TransientFailure from "@durablehooks/d1/TransientFailure";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { isSecret } from "@durablehooks/tenancy/domain/ApiKey";
import { Anyone, SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { RuntimeContext } from "alchemy";
import { Effect, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import type { Auth } from "./Auth.ts";
import { unavailable } from "./Unavailable.ts";

/** The token of an `Authorization: Bearer <token>` header, if it is one. */
export const bearerToken = (
  header: string | undefined,
): Option.Option<string> => {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return Option.fromNullishOr(match?.[1]);
};

/** What resolving a principal needs that the Worker built when it started. */
export interface Options {
  /** With sign-in off, every request is `Anyone`. */
  readonly signIn: boolean;
  readonly auth: Auth["Service"];
}

/** Gives the way to resolve the principal of the request being handled. */
export const make = ({ signIn, auth }: Options) =>
  Effect.gen(function* () {
    const keys = yield* ApiKeys;
    return Effect.gen(function* () {
      if (!signIn) {
        return new Anyone();
      }
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = bearerToken(request.headers["authorization"]);

      if (Option.isSome(token) && isSecret(token.value)) {
        const holder = yield* keys
          .authenticate(Redacted.make(token.value))
          .pipe(unavailable);
        if (Option.isNone(holder)) {
          return yield* new Unauthorized({
            message: "Invalid API key. Use another, or sign in.",
          });
        }
        return holder.value;
      }

      // A session: a cookie from a browser, or a bearer session token.
      const session = yield* auth.getSession().pipe(
        Effect.catch((error) =>
          // Better Auth answers 503 itself when the control database could
          // not run its statements (`Auth.ts`); anything else is a fault.
          error.statusCode === 503 || TransientFailure.isUnavailable(error)
            ? Effect.logError("the session could not be read", error).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ServiceUnavailable({
                      message: "Sign-in unavailable. Try again.",
                    }),
                  ),
                ),
              )
            : Effect.logError("reading the session failed", error).pipe(
                Effect.andThen(Effect.die(error)),
              ),
        ),
      );
      if (session === null) {
        return yield* new Unauthorized({
          message: "Not signed in. Sign in or send an API key.",
        });
      }
      return new SignedInUser({
        userId: UserId.make(session.user.id),
      });
    }).pipe(Effect.provide(RuntimeContext.phantom));
  });
