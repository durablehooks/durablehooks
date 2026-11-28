/**
 * Where a sender posts to for an environment: the origin the API says
 * ingest is served at (`GET /v1/addresses`), then `/in/<address>`. Only the
 * API knows the origin; `dh` is never told it otherwise.
 *
 * The address is an environment's slug, read from the directory. A stack
 * with sign-in off has no directory, so there, and only there, the address
 * is `local` or the identifier itself. Anywhere else a failure to read the
 * slug is the command's: an identifier would be posted to and answered 404,
 * which says nothing about what went wrong.
 */
import {
  type EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { Effect } from "effect";
import type { ApiClient } from "./Dh.ts";

/** The origin every address a sender posts to begins with. */
export const originOf = (api: ApiClient) =>
  api.addresses.get().pipe(Effect.map((addresses) => addresses.ingest));

/** An environment's address in `/in/<address>/<source>`. */
export const addressOf = (
  api: ApiClient,
  environmentId: EnvironmentId,
  local: boolean,
) => {
  const slug = api.environments
    .get({ params: { environmentId } })
    .pipe(Effect.map((environment): string => environment.slug));
  return local
    ? slug.pipe(
        Effect.catch(() =>
          Effect.succeed(
            environmentId === localEnvironment ? "local" : environmentId,
          ),
        ),
      )
    : slug;
};

/**
 * Where a sender posts to, before the source name, for a command that shows
 * it beside its own result. That result is already had, so an API that
 * cannot say where ingest is served leaves the path alone rather than
 * failing the command.
 */
export const baseOf = Effect.fnUntraced(function* (
  api: ApiClient,
  address: string,
) {
  const origin = yield* originOf(api).pipe(
    Effect.catch(() => Effect.succeed("")),
  );
  return `${origin}/in/${address}`;
});

/** `baseOf` an environment whose slug is not yet known. */
export const baseOfEnvironment = Effect.fnUntraced(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
  local: boolean,
) {
  return yield* baseOf(api, yield* addressOf(api, environmentId, local));
});
