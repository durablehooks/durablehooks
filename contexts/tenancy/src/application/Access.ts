/**
 * Who may reach what. Every use case that touches a workspace or an
 * environment asks here first, so the rules are written once.
 *
 * A refusal never says whether the thing exists. To someone without access,
 * an environment that is not theirs and one that was never created look the
 * same.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { Principal, SignedInUser } from "../domain/Principal.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { WorkspaceRepository } from "./WorkspaceRepository.ts";

/** The caller is known, and may not do this. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  message: Schema.String,
}) {}

/**
 * The refusal for an environment the caller may not reach, which is also
 * how one that does not exist is answered: the two are never told apart.
 */
export const noEnvironment = new Forbidden({
  message: "You do not have access to this environment.",
});
const noWorkspace = new Forbidden({
  message: "You do not have access to this workspace.",
});
const signInOff = new Forbidden({
  message:
    "This stack runs with sign-in off, so it has no accounts, workspaces or keys.",
});
const peopleOnly = new Forbidden({
  message: "An API key cannot do this. Sign in instead.",
});

export class Access extends Context.Service<
  Access,
  {
    /**
     * Succeeds if the caller may read and change this environment's data.
     * With sign-in off that is everyone, for any environment at all.
     */
    readonly toEnvironment: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, Forbidden | PersistenceError>;

    /**
     * Succeeds with the person if the caller is one and belongs to this
     * workspace. Workspaces are for people: a key never passes.
     */
    readonly toWorkspace: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<SignedInUser, Forbidden | PersistenceError>;

    /**
     * Succeeds with the person if the caller is one and belongs to the
     * workspace that owns this environment. For managing the environment
     * itself, such as its keys, which a key must not do.
     */
    readonly toManageEnvironment: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<SignedInUser, Forbidden | PersistenceError>;

    /** Succeeds with the person if the caller is one. */
    readonly asPerson: (
      principal: Principal,
    ) => Effect.Effect<SignedInUser, Forbidden>;
  }
>()("@durablehooks/tenancy/application/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const environments = yield* EnvironmentRepository;
      const workspaces = yield* WorkspaceRepository;

      const asPerson = (
        principal: Principal,
      ): Effect.Effect<SignedInUser, Forbidden> => {
        switch (principal._tag) {
          case "SignedInUser":
            return Effect.succeed(principal);
          case "Anyone":
            return Effect.fail(signInOff);
          case "KeyHolder":
            return Effect.fail(peopleOnly);
        }
      };

      const toWorkspace = Effect.fn("Access.toWorkspace")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        const person = yield* asPerson(principal);
        if (!(yield* workspaces.isMember(person.userId, workspaceId))) {
          return yield* noWorkspace;
        }
        return person;
      });

      const toManageEnvironment = Effect.fn("Access.toManageEnvironment")(
        function* (principal: Principal, environmentId: EnvironmentId) {
          const person = yield* asPerson(principal);
          const environment = yield* environments.findById(environmentId);
          if (
            Option.isNone(environment) ||
            !(yield* workspaces.isMember(
              person.userId,
              environment.value.workspaceId,
            ))
          ) {
            return yield* noEnvironment;
          }
          return person;
        },
      );

      const toEnvironment = Effect.fn("Access.toEnvironment")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
      ) {
        switch (principal._tag) {
          case "Anyone":
            return;
          case "KeyHolder":
            if (principal.environmentId !== environmentId) {
              return yield* noEnvironment;
            }
            return;
          case "SignedInUser":
            yield* toManageEnvironment(principal, environmentId);
        }
      });

      return Access.of({
        toEnvironment,
        toWorkspace,
        toManageEnvironment,
        asPerson,
      });
    }),
  );
}
