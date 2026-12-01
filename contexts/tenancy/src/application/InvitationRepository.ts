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
 * replaces exactly the invitations the use case read and checked: each is
 * revoked by its identifier, and then a new one is made, with its own
 * identifier and 7 days. The sign-in system makes none while any other is
 * pending for the address, so one that appeared after the read is neither
 * revoked nor replaced (`InvitedMeanwhile`). An invitation's role never
 * changes once it is made, which is what makes revoking by identifier
 * sound. Sending one again keeps the invitation and gives it 7 days from
 * then, written by identifier on its row (the one exception to writing
 * through the sign-in system: see `sendAgain`).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Context,
  type DateTime,
  type Effect,
  type Option,
  Schema,
} from "effect";
import type {
  InvitationId,
  Inviter,
  PendingInvitation,
  StoredStatus,
} from "../domain/Invitation.ts";
import type { UserId } from "../domain/UserId.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";
import type { WorkspaceRole } from "../domain/WorkspaceRole.ts";

/**
 * The address was invited to the workspace while this invitation was
 * being made, so it was not made: the other invitation stands, whoever
 * made it and whatever it gives, which this does not say.
 */
export class InvitedMeanwhile extends Schema.TaggedError<InvitedMeanwhile>()(
  "InvitedMeanwhile",
  { message: Schema.String },
) {}

/**
 * The sign-in system does not take the address as one it can invite,
 * though it passed our own check (`EmailAddress` is looser than the
 * sign-in system's, and stays so: operators' sign-up list shares it).
 * Nothing was made. `field` names what to correct.
 */
export class AddressNotInvitable extends Schema.TaggedError<AddressNotInvitable>()(
  "AddressNotInvitable",
  { field: Schema.Literal("email"), message: Schema.String },
) {}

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
     * Revokes the invitations `replacing` names, by identifier, then
     * invites `email` to the workspace with `role`. Fails with
     * `InvitedMeanwhile`, making nothing, if any other invitation is
     * pending for the address by then, and with `AddressNotInvitable`
     * if the sign-in system will not take the address. Says which
     * invitation it made.
     */
    readonly invite: (input: {
      readonly workspaceId: WorkspaceId;
      readonly email: string;
      readonly role: WorkspaceRole;
      readonly replacing: ReadonlyArray<InvitationId>;
    }) => Effect.Effect<
      InvitationId,
      InvitedMeanwhile | AddressNotInvitable | PersistenceError
    >;

    /**
     * Gives the invitation `id` a new expiry, `expiresAt`, only while it is
     * still pending, of `workspaceId`, with `role`: one conditional write
     * by identifier, and says whether it wrote. The one write to an
     * invitation that is not the sign-in system's own: it offers sending
     * again only by address, which could extend, or make, another
     * invitation than the one checked, and `Access` has already decided.
     */
    readonly sendAgain: (input: {
      readonly id: InvitationId;
      readonly workspaceId: WorkspaceId;
      readonly role: WorkspaceRole;
      readonly expiresAt: DateTime.Utc;
    }) => Effect.Effect<boolean, PersistenceError>;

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
