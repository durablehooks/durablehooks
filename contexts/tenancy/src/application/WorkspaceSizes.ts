/**
 * The port to how large a workspace is, for whoever holds it to a plan's
 * limits (the API Worker, docs/billing.md, "The limits at the API"): its
 * environments, its members and pending invitations, and the workspaces a
 * person owns. Counts, each one statement, so a limit costs a read or two
 * before what it guards.
 *
 * Plain reads with no caller: whoever asks has asked `Access` first, or is
 * the sign-in system making a workspace for the person it has signed in.
 * What a plan allows is not this context's to know.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { UserId } from "../domain/UserId.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";

/** A workspace's people: members, and invitations still pending. */
export interface Seats {
  readonly members: number;
  readonly pending: number;
}

export class WorkspaceSizes extends Context.Service<
  WorkspaceSizes,
  {
    /** A workspace's environments, its members' local ones not counted. */
    readonly sharedEnvironments: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<number, PersistenceError>;

    /**
     * A workspace's members, and its invitations pending and not past
     * their time at `now`, leaving out any to `except`: the invitation a
     * new one to that address would replace.
     */
    readonly seats: (
      workspaceId: WorkspaceId,
      now: DateTime.Utc,
      except?: string,
    ) => Effect.Effect<Seats, PersistenceError>;

    /** The workspaces a person is an owner of. */
    readonly ownedBy: (
      userId: UserId,
    ) => Effect.Effect<ReadonlyArray<WorkspaceId>, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/WorkspaceSizes") {}
