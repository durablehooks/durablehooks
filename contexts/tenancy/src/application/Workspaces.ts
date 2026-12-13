/**
 * The use cases for workspaces: start one, see the ones you are in, and see
 * who else is in one.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer } from "effect";
import { maxMembers, type Member } from "../domain/Member.ts";
import type { Principal } from "../domain/Principal.ts";
import type {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "../domain/Workspace.ts";
import type { WorkspaceWithEnvironments } from "../domain/WorkspaceWithEnvironments.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { Access, type Forbidden } from "./Access.ts";
import { WorkspaceRepository } from "./WorkspaceRepository.ts";

export class Workspaces extends Context.Service<
  Workspaces,
  {
    /** Creates a workspace owned by the caller. */
    readonly create: (
      principal: Principal,
      input: { readonly name: DisplayName },
    ) => Effect.Effect<Workspace, Forbidden | PersistenceError>;

    /** The workspaces the caller belongs to, oldest first. */
    readonly list: (
      principal: Principal,
    ) => Effect.Effect<ReadonlyArray<Workspace>, Forbidden | PersistenceError>;

    /** The caller's workspaces with their environments, both oldest first. */
    readonly places: (
      principal: Principal,
    ) => Effect.Effect<
      ReadonlyArray<WorkspaceWithEnvironments>,
      Forbidden | PersistenceError
    >;

    /** The members of a workspace the caller belongs to, first joined first. */
    readonly members: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<Member>, Forbidden | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/Workspaces") {
  static readonly layer = Layer.effect(
    Workspaces,
    Effect.gen(function* () {
      const access = yield* Access;
      const workspaces = yield* WorkspaceRepository;
      const environments = yield* EnvironmentRepository;

      const create = Effect.fn("Workspaces.create")(function* (
        principal: Principal,
        input: { readonly name: DisplayName },
      ) {
        const person = yield* access.asPerson(principal);
        return yield* workspaces.create({
          name: input.name,
          owner: person.userId,
        });
      });

      const list = Effect.fn("Workspaces.list")(function* (
        principal: Principal,
      ) {
        const person = yield* access.asPerson(principal);
        return yield* workspaces.listFor(person.userId);
      });

      const places = Effect.fn("Workspaces.places")(function* (
        principal: Principal,
      ) {
        const person = yield* access.asPerson(principal);
        return yield* environments.placesFor(person.userId);
      });

      const members = Effect.fn("Workspaces.members")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        yield* access.toWorkspace(principal, workspaceId);
        return yield* workspaces.membersOf(workspaceId, maxMembers);
      });

      return Workspaces.of({ create, list, places, members });
    }),
  );
}
