/** The port to the directory of environments. */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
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
  }
>()("@durablehooks/tenancy/application/EnvironmentRepository") {}
