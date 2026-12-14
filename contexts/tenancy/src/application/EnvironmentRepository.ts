/**
 * The port to the directory of environments. A member's local environment
 * is a row like any other, with `localTo` set: at most one per member per
 * workspace, which the store enforces, since two requests may ask to make
 * it at once and the control database has no transactions.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Environment } from "../domain/Environment.ts";
import type { EnvironmentSlug } from "../domain/EnvironmentSlug.ts";
import type { LinkedMachine } from "../domain/LinkedMachine.ts";
import type { UserId } from "../domain/UserId.ts";
import type { WorkspaceWithEnvironments } from "../domain/WorkspaceWithEnvironments.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";

export class EnvironmentRepository extends Context.Service<
  EnvironmentRepository,
  {
    readonly add: (
      environment: Environment,
    ) => Effect.Effect<void, PersistenceError>;

    readonly findById: (
      id: EnvironmentId,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /** The environment only if this user belongs to its workspace. */
    readonly findForMember: (
      id: EnvironmentId,
      userId: UserId,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /** All of this member's workspaces and their environments in one read. */
    readonly placesFor: (
      userId: UserId,
    ) => Effect.Effect<
      ReadonlyArray<WorkspaceWithEnvironments>,
      PersistenceError
    >;

    readonly findBySlug: (
      slug: EnvironmentSlug,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /**
     * Adds a member's local environment (`localTo` set), unless the member
     * already has one in that workspace: then nothing is written, and the
     * one there stays. One statement, so two at once make one.
     */
    readonly addLocal: (
      environment: Environment,
    ) => Effect.Effect<void, PersistenceError>;

    /** The local environment of this member in this workspace, if made. */
    readonly findLocal: (
      workspaceId: WorkspaceId,
      userId: UserId,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /**
     * The environments among `ids` that the directory has, oldest first. One
     * the directory no longer has is left out. One statement, however many.
     */
    readonly findMany: (
      ids: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<ReadonlyArray<Environment>, PersistenceError>;

    /**
     * How many environments there are, and how many of them the
     * directory's copy says are suspended. One statement.
     */
    readonly count: () => Effect.Effect<
      { readonly total: number; readonly suspended: number },
      PersistenceError
    >;

    /**
     * The identifiers of up to `limit` environments, in the order of their
     * identifiers, after `after` when given: a stable order to walk every
     * environment in, a page at a time. One statement.
     */
    readonly listIds: (query: {
      readonly after?: EnvironmentId | undefined;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<EnvironmentId>, PersistenceError>;

    /** A workspace's environments, oldest first. */
    readonly listByWorkspace: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<Environment>, PersistenceError>;

    /**
     * The environments of every workspace `workspaceIds` names, oldest
     * first. One statement, however many workspaces, never one per
     * workspace.
     */
    readonly listByWorkspaces: (
      workspaceIds: ReadonlyArray<WorkspaceId>,
    ) => Effect.Effect<ReadonlyArray<Environment>, PersistenceError>;

    /**
     * Writes the directory's copy of when the environment was suspended,
     * or `null` for not suspended. Nothing for an environment not there.
     */
    readonly setSuspendedAt: (
      id: EnvironmentId,
      at: DateTime.Utc | null,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Writes the machine the environment was last listened to from, in
     * place of any before it, in one statement. Nothing for an environment
     * not there.
     */
    readonly setMachine: (
      id: EnvironmentId,
      machine: LinkedMachine,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Writes the machine only if the environment has none recorded yet, in
     * one statement, and answers whether it did: true for the first machine
     * the environment was ever listened to from. Two at once, one is.
     * False, and nothing written, for one that has a machine or is not
     * there.
     */
    readonly setFirstMachine: (
      id: EnvironmentId,
      machine: LinkedMachine,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Removes the environment's record. Nothing if it is not there. */
    readonly remove: (
      id: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/EnvironmentRepository") {}
