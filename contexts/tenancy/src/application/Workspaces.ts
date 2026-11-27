/** The use cases for workspaces: start one, and see the ones you are in. */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer } from "effect";
import type { Principal } from "../domain/Principal.ts";
import type { DisplayName, Workspace } from "../domain/Workspace.ts";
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
  }
>()("@durablehooks/tenancy/application/Workspaces") {
  static readonly layer = Layer.effect(
    Workspaces,
    Effect.gen(function* () {
      const access = yield* Access;
      const workspaces = yield* WorkspaceRepository;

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

      return Workspaces.of({ create, list });
    }),
  );
}
