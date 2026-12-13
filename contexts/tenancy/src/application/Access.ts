/**
 * Who may reach what. Every use case that touches a workspace or an
 * environment asks here first, so the rules are written once.
 *
 * A refusal never says whether the thing exists. To someone without access,
 * an environment that is not theirs and one that was never created look the
 * same.
 *
 * Inviting people to a workspace, and seeing or revoking its pending
 * invitations, is for a member whose role allows it (`WorkspaceRole`:
 * an owner or an admin), and nobody may give a role above their own, nor
 * replace, send again or revoke an invitation that gives one. An
 * invitation itself is answered only to the account it was sent to, which
 * `Invitations` decides, since that is a matter of the address and not of
 * membership.
 *
 * What a workspace as a whole has used (`toWorkspaceUsage`) is read by
 * its members, and by a key of any of its environments, since a key in
 * CI is what may be refused for the allowance.
 *
 * A saved view is its owner's alone (`toOwnViews`): a person manages
 * their own in an environment they may reach, never another member's;
 * with sign-in off the stack's one developer has views as `local`; a key
 * has none.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { Environment } from "../domain/Environment.ts";
import type { Principal, SignedInUser } from "../domain/Principal.ts";
import * as SavedView from "../domain/SavedView.ts";
import type { SavedViewOwner } from "../domain/SavedView.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";
import {
  highest,
  mayGive,
  mayInvite,
  type WorkspaceRole,
} from "../domain/WorkspaceRole.ts";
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
  message: "Sign-in is off: there are no accounts, workspaces or keys.",
});
const mayNotInvite = new Forbidden({
  message: "Only owners and admins can invite people.",
});
const roleAboveYours = new Forbidden({
  message: "You cannot give a role above your own.",
});
const replacesRoleAboveYours = new Forbidden({
  message:
    "This address has a pending invitation with a role above yours. Ask someone who can give that role.",
});
const peopleOnly = new Forbidden({
  message: "An API key cannot do this. Sign in instead.",
});
const viewsArePeoples = new Forbidden({
  message: "API keys have no saved views. Sign in instead.",
});

export class Access extends Context.Service<
  Access,
  {
    /**
     * Succeeds if the caller may read and change this environment's data.
     * Return the row read to authorize a member. Keys and open stacks
     * need no lookup, so their callers get None on success.
     */
    readonly toEnvironment: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      Option.Option<Environment>,
      Forbidden | PersistenceError
    >;

    /**
     * Succeeds with the person if the caller is one and belongs to this
     * workspace. Workspaces are for people: a key never passes.
     */
    readonly toWorkspace: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<SignedInUser, Forbidden | PersistenceError>;

    /**
     * Succeeds if the caller may read what this workspace has used: a
     * member, or a key of one of its environments. With sign-in off there
     * are no workspaces.
     */
    readonly toWorkspaceUsage: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<void, Forbidden | PersistenceError>;

    /**
     * Succeeds with the person if the caller is one and belongs to the
     * workspace that owns this environment. For managing the environment
     * itself, such as its keys, which a key must not do.
     */
    readonly toManageEnvironment: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<SignedInUser, Forbidden | PersistenceError>;

    /**
     * Succeeds with the person and their role if the caller is one,
     * belongs to this workspace, and their role lets them invite people
     * and see and revoke its invitations.
     */
    readonly toManageInvitations: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<
      { readonly person: SignedInUser; readonly role: WorkspaceRole },
      Forbidden | PersistenceError
    >;

    /**
     * As `toManageInvitations`, and the role an invitation would give is
     * not above the caller's own, nor is the role of any pending
     * invitation it would replace (`replacing`).
     */
    readonly toInvite: (
      principal: Principal,
      workspaceId: WorkspaceId,
      role: WorkspaceRole,
      replacing: ReadonlyArray<WorkspaceRole>,
    ) => Effect.Effect<SignedInUser, Forbidden | PersistenceError>;

    /**
     * Succeeds with whose saved views in this environment the caller
     * manages: their own, and nobody else's. A person's are theirs, once
     * they may reach the environment; with sign-in off the stack's one
     * developer's (`local`). A key has none: views belong to people.
     */
    readonly toOwnViews: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<SavedViewOwner, Forbidden | PersistenceError>;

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

      const toWorkspaceUsage = Effect.fn("Access.toWorkspaceUsage")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        switch (principal._tag) {
          case "Anyone":
            return yield* signInOff;
          case "KeyHolder": {
            const environment = yield* environments.findById(
              principal.environmentId,
            );
            if (
              Option.isNone(environment) ||
              environment.value.workspaceId !== workspaceId
            ) {
              return yield* noWorkspace;
            }
            return;
          }
          case "SignedInUser":
            yield* toWorkspace(principal, workspaceId);
        }
      });

      const toManageInvitations = Effect.fn("Access.toManageInvitations")(
        function* (principal: Principal, workspaceId: WorkspaceId) {
          const person = yield* asPerson(principal);
          const stored = yield* workspaces.roleOf(person.userId, workspaceId);
          if (Option.isNone(stored)) {
            return yield* noWorkspace;
          }
          const role = highest(stored.value);
          if (Option.isNone(role) || !mayInvite(role.value)) {
            return yield* mayNotInvite;
          }
          return { person, role: role.value };
        },
      );

      const toInvite = Effect.fn("Access.toInvite")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
        given: WorkspaceRole,
        replacing: ReadonlyArray<WorkspaceRole>,
      ) {
        const { person, role } = yield* toManageInvitations(
          principal,
          workspaceId,
        );
        if (!mayGive(role, given)) {
          return yield* roleAboveYours;
        }
        if (replacing.some((replaced) => !mayGive(role, replaced))) {
          return yield* replacesRoleAboveYours;
        }
        return person;
      });

      const forMember = Effect.fn("Access.forMember")(function* (
        person: SignedInUser,
        environmentId: EnvironmentId,
      ) {
        const found = yield* environments.findForMember(
          environmentId,
          person.userId,
        );
        if (Option.isNone(found)) return yield* noEnvironment;
        return found.value;
      });

      const toManageEnvironment = Effect.fn("Access.toManageEnvironment")(
        function* (principal: Principal, environmentId: EnvironmentId) {
          const person = yield* asPerson(principal);
          yield* forMember(person, environmentId);
          return person;
        },
      );

      const toEnvironment = Effect.fn("Access.toEnvironment")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
      ) {
        switch (principal._tag) {
          case "Anyone":
            return Option.none();
          case "KeyHolder":
            if (principal.environmentId !== environmentId) {
              return yield* noEnvironment;
            }
            return Option.none();
          case "SignedInUser":
            return Option.some(yield* forMember(principal, environmentId));
        }
      });

      const toOwnViews = Effect.fn("Access.toOwnViews")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
      ) {
        switch (principal._tag) {
          case "Anyone":
            return SavedView.localOwner;
          case "KeyHolder":
            return yield* viewsArePeoples;
          case "SignedInUser": {
            const person = yield* toManageEnvironment(principal, environmentId);
            return SavedView.ownerOf(person.userId);
          }
        }
      });

      return Access.of({
        toOwnViews,
        toEnvironment,
        toWorkspace,
        toWorkspaceUsage,
        toManageEnvironment,
        toManageInvitations,
        toInvite,
        asPerson,
      });
    }),
  );
}
