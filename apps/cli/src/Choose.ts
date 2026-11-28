/**
 * What `dh login` and `dh use` choose an environment from, and asking the
 * person to choose when there are several: the effects `Selection.ts`
 * decides between. Nobody is asked when stdin or stdout is not a terminal,
 * so a script gets the error that lists them instead of a prompt.
 */
import type { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Option } from "effect";
import { Prompt } from "effect/cli";
import type { ApiClient } from "./Dh.ts";
import type { Placed } from "./Selection.ts";

/** Every environment the caller can see, across their workspaces. */
export const everyEnvironment = Effect.fnUntraced(function* (
  api: ApiClient,
  workspaces: ReadonlyArray<Workspace>,
) {
  const lists = yield* Effect.forEach(workspaces, (workspace) =>
    api.environments
      .list({ params: { workspaceId: workspace.id } })
      .pipe(
        Effect.map((all) =>
          all.map((environment): Placed => ({ workspace, environment })),
        ),
      ),
  );
  return lists.flat();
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
    message: "Which environment should commands act on?",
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
