/**
 * The port to invitations to workspaces, which are the sign-in system's
 * (its organization plugin's `invitation` table), as workspaces and their
 * members are. Reads go to its tables; making, revoking, accepting and
 * declining one are the sign-in system's to do, through its own rules, and
 * are done as the person whose request is being answered: the Worker that
 * hosts the sign-in system supplies that half, and `Access` has already
 * said they may.
 *
 * Inviting an address that has a pending invitation to the workspace
 * replaces it: the old one is revoked and a new one made, with its own
 * identifier and 7 days. Sending one again keeps the invitation and gives
 * it 7 days from then.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type {
  InvitationId,
  Inviter,
  PendingInvitation,
  StoredStatus,
} from "../domain/Invitation.ts";
import type { UserId } from "../domain/UserId.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";
import type { WorkspaceRole } from "../domain/WorkspaceRole.ts";

/** An invitation as it is stored, with the names its readers are shown. */
export interface StoredInvitation {
  readonly id: InvitationId;
  readonly workspaceId: WorkspaceId;
  readonly workspaceName: string;
  /** In lower case. */
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly status: StoredStatus;
  readonly createdAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
  readonly invitedBy: Inviter;
}

/** The account a request comes from, as an invitation is matched to it. */
export interface Recipient {
  /** In lower case. */
  readonly email: string;
  /** Whether the address was confirmed with a code. */
  readonly confirmed: boolean;
}

export class InvitationRepository extends Context.Service<
  InvitationRepository,
  {
    readonly find: (
      id: InvitationId,
    ) => Effect.Effect<Option.Option<StoredInvitation>, PersistenceError>;

    /**
     * A workspace's invitations that are pending and not past their time
     * at `now`, newest first, up to `limit`.
     */
    readonly pendingIn: (
      workspaceId: WorkspaceId,
      now: DateTime.Utc,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<PendingInvitation>, PersistenceError>;

    /**
     * The workspace's invitations to `email` that are pending and not past
     * their time at `now`: what inviting it again would replace.
     */
    readonly pendingFor: (
      workspaceId: WorkspaceId,
      email: string,
      now: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<PendingInvitation>, PersistenceError>;

    /** Whether an account with this address is a member of the workspace. */
    readonly isMemberAddress: (
      workspaceId: WorkspaceId,
      email: string,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** The address of an account, and whether it is confirmed. */
    readonly recipient: (
      userId: UserId,
    ) => Effect.Effect<Option.Option<Recipient>, PersistenceError>;

    /**
     * Invites `email` to the workspace with `role`, replacing a pending
     * invitation it had there; or, `again`, gives the pending one 7 days
     * from now. Says which invitation it is.
     */
    readonly invite: (input: {
      readonly workspaceId: WorkspaceId;
      readonly email: string;
      readonly role: WorkspaceRole;
      readonly again: boolean;
    }) => Effect.Effect<InvitationId, PersistenceError>;

    readonly revoke: (
      id: InvitationId,
    ) => Effect.Effect<void, PersistenceError>;

    /** Makes the caller a member with the invitation's role. */
    readonly accept: (
      id: InvitationId,
    ) => Effect.Effect<void, PersistenceError>;

    readonly decline: (
      id: InvitationId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/InvitationRepository") {}
