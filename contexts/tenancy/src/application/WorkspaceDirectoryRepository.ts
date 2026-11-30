/**
 * The port to every workspace, across tenants, for the control plane.
 * `WorkspaceRepository` reads workspaces on behalf of one person; this one
 * reads all of them, with their sizes, on behalf of an operator.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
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
     * The workspaces among `ids` that exist, in no order. A workspace the
     * directory no longer has is left out.
     */
    readonly findMany: (
      ids: ReadonlyArray<WorkspaceId>,
    ) => Effect.Effect<ReadonlyArray<WorkspaceSummary>, PersistenceError>;

    /**
     * How many workspaces there are, and how many of them were made at or
     * after `createdSince`. One statement.
     */
    readonly count: (query: {
      readonly createdSince: DateTime.Utc;
    }) => Effect.Effect<
      { readonly total: number; readonly created: number },
      PersistenceError
    >;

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
