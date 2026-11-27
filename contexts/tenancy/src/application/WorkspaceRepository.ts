/**
 * The port to wherever workspaces and their members are kept. They belong to
 * the sign-in system, so this context reads and creates them through it and
 * stores nothing about them itself.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect } from "effect";
import type { UserId } from "../domain/UserId.ts";
import type {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "../domain/Workspace.ts";

export class WorkspaceRepository extends Context.Service<
  WorkspaceRepository,
  {
    /** Creates a workspace with this person as its owner. */
    readonly create: (input: {
      readonly name: DisplayName;
      readonly owner: UserId;
    }) => Effect.Effect<Workspace, PersistenceError>;

    /** The workspaces a person belongs to, oldest first. */
    readonly listFor: (
      userId: UserId,
    ) => Effect.Effect<ReadonlyArray<Workspace>, PersistenceError>;

    readonly isMember: (
      userId: UserId,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/WorkspaceRepository") {}
