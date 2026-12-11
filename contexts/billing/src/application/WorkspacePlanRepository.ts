/**
 * The port to where each workspace's plan is kept: the control database's
 * `workspace_plans`. A workspace with no row is on Free, which the port
 * leaves to `Plans` to say: it answers only the rows there are.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { PlanName } from "../domain/Plan.ts";
import type { WorkspaceRef } from "../domain/WorkspaceRef.ts";

export class WorkspacePlanRepository extends Context.Service<
  WorkspacePlanRepository,
  {
    /** One workspace's plan, if it has a row. */
    readonly planOf: (
      workspaceId: WorkspaceRef,
    ) => Effect.Effect<Option.Option<PlanName>, PersistenceError>;

    /** The plan of each of some workspaces that has a row; one statement. */
    readonly plansOf: (
      workspaceIds: ReadonlyArray<WorkspaceRef>,
    ) => Effect.Effect<ReadonlyMap<WorkspaceRef, PlanName>, PersistenceError>;
  }
>()("@durablehooks/billing/application/WorkspacePlanRepository") {}
