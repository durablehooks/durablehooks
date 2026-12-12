/** The checks each edition supplies to the API and sign-in system. */
import type { Forbidden } from "@durablehooks/tenancy/application/Access";
import type { PlanLimitReached } from "@durablehooks/api/Billing";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import type { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { Effect } from "effect";
export type Refused = PlanLimitReached | PersistenceError;
export interface Checks {
  /** Whether plans are held to at all. */
  readonly enabled: boolean;
  readonly checkWorkspace: boolean;
  /** A new workspace owned by this person. */
  readonly workspace: (
    userId: UserId,
  ) => Effect.Effect<void, Refused | Forbidden>;
  /** A new environment in this workspace, not a member's local one. */
  readonly environment: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<void, Refused>;
  /** A new invitation into this workspace, for this address. */
  readonly invitation: (
    workspaceId: WorkspaceId,
    email: string,
  ) => Effect.Effect<void, Refused>;
  /** An invitation into this workspace accepted. */
  readonly acceptance: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<void, Refused>;
  /** Routing applied to an environment of this workspace. */
  readonly routing: (
    workspaceId: WorkspaceId,
    definition: RoutingDefinition,
  ) => Effect.Effect<void, Refused>;
}
