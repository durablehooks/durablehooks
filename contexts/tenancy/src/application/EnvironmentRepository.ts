/** The port to the directory of environments. */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Environment } from "../domain/Environment.ts";
import type { EnvironmentSlug } from "../domain/EnvironmentSlug.ts";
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

    readonly findBySlug: (
      slug: EnvironmentSlug,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /** A workspace's environments, oldest first. */
    readonly listByWorkspace: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<Environment>, PersistenceError>;

    /**
     * Writes the directory's copy of when the environment was suspended,
     * or `null` for not suspended. Nothing for an environment not there.
     */
    readonly setSuspendedAt: (
      id: EnvironmentId,
      at: DateTime.Utc | null,
    ) => Effect.Effect<void, PersistenceError>;

    /** Removes the environment's record. Nothing if it is not there. */
    readonly remove: (
      id: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/EnvironmentRepository") {}
