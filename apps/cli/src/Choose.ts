/**
 * What `dh login` and `dh use` choose an environment from, and asking the
 * person to choose when there are several: the effects `Selection.ts`
 * decides between. Nobody is asked when stdin or stdout is not a terminal,
 * so a script gets the error that lists them instead of a prompt.
 */
import { Effect, Option } from "effect";
import { Prompt } from "effect/cli";
import { HttpClientError } from "effect/http";
import type { ApiClient } from "./Dh.ts";
import type { Placed } from "./Selection.ts";

/** Older servers expose only the individual workspace listings. */
const legacyPlaces = Effect.fnUntraced(function* (api: ApiClient) {
  const workspaces = yield* api.workspaces.list();
  return yield* Effect.forEach(workspaces, (workspace) =>
    Effect.map(
      api.environments.list({ params: { workspaceId: workspace.id } }),
      (environments) => ({ workspace, environments }),
    ),
  );
});

/** Keep empty workspaces for login, and flatten the choices for both commands. */
export const load = Effect.fn("Choose.load")(function* (api: ApiClient) {
  const places = yield* api.workspaces.places().pipe(
    Effect.catchIf(
      (error) =>
        HttpClientError.isHttpClientError(error) &&
        error.response?.status === 404,
      () => legacyPlaces(api),
    ),
  );
  return {
    workspaces: places.map(({ workspace }) => workspace),
    all: places.flatMap(({ workspace, environments }) =>
      environments.map((environment): Placed => ({ workspace, environment })),
    ),
  };
});

/** Whether a person is at the keyboard to choose from a list. */
const interactive = Effect.sync(
  () => process.stdin.isTTY === true && process.stdout.isTTY === true,
);

/** Asks which environment, when someone is there to answer. */
export const ask = Effect.fnUntraced(function* (all: ReadonlyArray<Placed>) {
  if (!(yield* interactive)) {
    return Option.none<Placed>();
  }
  return yield* Prompt.Select({
    message: "Choose an environment",
    choices: all.map((placed) => ({
      title: `${placed.workspace.name} / ${placed.environment.name}`,
      description: `/in/${placed.environment.slug}`,
      value: placed,
    })),
  }).pipe(
    Effect.map(Option.some),
    Effect.catch(() => Effect.succeed(Option.none<Placed>())),
  );
});
