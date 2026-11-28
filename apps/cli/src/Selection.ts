/**
 * Which environment or workspace a command means, when the person did not
 * say outright: what `dh login` selects after signing in, what `dh use`
 * finds for a word, and the workspace a command acts in.
 *
 * The rules are the same everywhere: exactly one candidate is taken
 * without asking; several are asked about when someone is at the keyboard
 * (the command does that), and otherwise listed in an error that says how
 * to name one. A word names an environment by its identifier, then its
 * slug, then its name in any case, so a name two environments share is
 * never guessed between.
 *
 * It is pure, so every case is tested in a table; the commands fetch what
 * it decides from, and do what it says.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import type {
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { Option, Result, Schema } from "effect";
import * as TenancyFormat from "./TenancyFormat.ts";

/** An environment with the workspace it belongs to. */
export interface Placed {
  readonly workspace: Workspace;
  readonly environment: Environment;
}

export const placedLine = ({ workspace, environment }: Placed): string =>
  `${workspace.name} / ${TenancyFormat.environmentLine(environment)}`;

/** The one item, when there is exactly one. */
export const only = <A>(all: ReadonlyArray<A>): Option.Option<A> => {
  const [first, ...others] = all;
  return first !== undefined && others.length === 0
    ? Option.some(first)
    : Option.none();
};

/** Finds the environments a word names: an identifier, a slug, or a name. */
export const named = (
  all: ReadonlyArray<Placed>,
  word: string,
): ReadonlyArray<Placed> => {
  const byId = all.filter((placed) => placed.environment.id === word);
  if (byId.length > 0) {
    return byId;
  }
  const bySlug = all.filter((placed) => placed.environment.slug === word);
  if (bySlug.length > 0) {
    return bySlug;
  }
  return all.filter(
    (placed) => placed.environment.name.toLowerCase() === word.toLowerCase(),
  );
};

/** What `dh use` was asked for cannot be selected. */
export class SelectionUnclear extends Schema.TaggedError<SelectionUnclear>()(
  "SelectionUnclear",
  { message: Schema.String },
) {}

export const noEnvironments = new SelectionUnclear({
  message:
    "You have no environments yet. Create one with `dh environments create <name>`.",
});

/** The one environment a word names, or why there is not one. */
export const pick = (
  all: ReadonlyArray<Placed>,
  word: string,
): Result.Result<Placed, SelectionUnclear> => {
  const matches = named(all, word);
  if (matches.length === 0) {
    return Result.fail(
      new SelectionUnclear({
        message: [
          `No environment is called ${word}. You have:`,
          ...all.map(placedLine),
        ].join("\n"),
      }),
    );
  }
  return Option.match(only(matches), {
    onSome: Result.succeed,
    onNone: () =>
      Result.fail(
        new SelectionUnclear({
          message: [
            `Several environments are called ${word}. Name one by its identifier:`,
            ...matches.map(placedLine),
          ].join("\n"),
        }),
      ),
  });
};

/** Nothing was named, there are several, and nobody could be asked. */
export const unnamed = (all: ReadonlyArray<Placed>): SelectionUnclear =>
  new SelectionUnclear({
    message: [
      "Name the environment: dh use <environment>. You have:",
      ...all.map(placedLine),
    ].join("\n"),
  });

/** What to do after signing in, from what the account has. */
export type AfterLogin =
  /** No workspace: make one, with an environment in it. */
  | { readonly _tag: "CreateWorkspace" }
  /** One workspace and no environment: make one there. */
  | { readonly _tag: "CreateEnvironment"; readonly workspace: Workspace }
  /** Several workspaces and no environment: which to make one in is theirs. */
  | { readonly _tag: "Nowhere" }
  /** The one selected before, or the only one. */
  | { readonly _tag: "Picked"; readonly placed: Placed }
  /** Several, none selected before: ask, if someone can answer. */
  | { readonly _tag: "Ask"; readonly all: ReadonlyArray<Placed> };

export const afterLogin = (
  workspaces: ReadonlyArray<Workspace>,
  all: ReadonlyArray<Placed>,
  previous: EnvironmentId | undefined,
): AfterLogin => {
  const [first, ...others] = workspaces;
  if (first === undefined) {
    return { _tag: "CreateWorkspace" };
  }
  if (all.length === 0) {
    return others.length === 0
      ? { _tag: "CreateEnvironment", workspace: first }
      : { _tag: "Nowhere" };
  }
  const kept = all.find((placed) => placed.environment.id === previous);
  if (kept !== undefined) {
    return { _tag: "Picked", placed: kept };
  }
  return Option.match(only(all), {
    onSome: (placed): AfterLogin => ({ _tag: "Picked", placed }),
    onNone: (): AfterLogin => ({ _tag: "Ask", all }),
  });
};

/** The workspace a command needs was not named and could not be guessed. */
export class WorkspaceUnclear extends Schema.TaggedError<WorkspaceUnclear>()(
  "WorkspaceUnclear",
  { message: Schema.String },
) {}

/** The only workspace the caller is in, or why there is not one. */
export const workspaceOf = (
  all: ReadonlyArray<Workspace>,
): Result.Result<WorkspaceId, WorkspaceUnclear> => {
  if (all.length === 0) {
    return Result.fail(
      new WorkspaceUnclear({
        message:
          "You are in no workspace. Create one with `dh workspaces create <name>`.",
      }),
    );
  }
  return Option.match(only(all), {
    onSome: (workspace) => Result.succeed(workspace.id),
    onNone: () =>
      Result.fail(
        new WorkspaceUnclear({
          message: [
            "You are in several workspaces. Name one with --workspace:",
            ...all.map(TenancyFormat.workspaceLine),
          ].join("\n"),
        }),
      ),
  });
};
