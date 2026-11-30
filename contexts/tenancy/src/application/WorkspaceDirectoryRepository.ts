/**
 * The port to every workspace, across tenants, for the control plane.
 * `WorkspaceRepository` reads workspaces on behalf of one person; this one
 * reads all of them, with their sizes, on behalf of an operator.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { WorkspaceId } from "../domain/Workspace.ts";
import type { WorkspaceMemberEntry } from "../domain/WorkspaceMemberEntry.ts";
import type { WorkspaceSummary } from "../domain/WorkspaceSummary.ts";

export class WorkspaceDirectoryRepository extends Context.Service<
  WorkspaceDirectoryRepository,
  {
    /**
     * Workspaces newest first, up to `limit`: older than the workspace
     * `before` names, if given, and with `nameContains` in their name,
     * ignoring case, if given.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: WorkspaceId | undefined;
      readonly nameContains: string | undefined;
    }) => Effect.Effect<ReadonlyArray<WorkspaceSummary>, PersistenceError>;

    readonly find: (
      id: WorkspaceId,
    ) => Effect.Effect<Option.Option<WorkspaceSummary>, PersistenceError>;

    /**
     * The workspaces `ids` names that exist, in no particular order. As
     * many statements as `ids` needs, each under the bound-value limit.
     */
    readonly findMany: (
      ids: ReadonlyArray<WorkspaceId>,
    ) => Effect.Effect<ReadonlyArray<WorkspaceSummary>, PersistenceError>;

    /**
     * A workspace's members, in the order they joined, up to `limit`, each
     * with whether their account is disabled and when it was last active.
     */
    readonly membersOf: (
      id: WorkspaceId,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<WorkspaceMemberEntry>, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/WorkspaceDirectoryRepository") {}
