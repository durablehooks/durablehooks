/**
 * The port that says which workspace each of some environments belongs
 * to, for the ledger to attribute their usage. The meter Worker fills it
 * from the directory (the control database); with sign-in off there is
 * none, and every answer is null.
 *
 * A port of its own because the directory is tenancy's, and contexts never
 * import each other: a workspace crosses here as the text of its
 * identifier.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect } from "effect";
import type { WorkspaceRef } from "../domain/UsageScope.ts";

export class Owners extends Context.Service<
  Owners,
  {
    /**
     * The workspace of each environment asked about, or null where the
     * directory has no row for it (sign-in off, or deleted). An
     * environment left out of the answer counts as null.
     */
    readonly of: (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<
      ReadonlyMap<EnvironmentId, WorkspaceRef | null>,
      PersistenceError
    >;
  }
>()("@durablehooks/usage/application/Owners") {}
