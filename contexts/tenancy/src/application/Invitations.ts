/**
 * Inviting a teammate into a workspace, on a deployment that sends mail:
 * for a member who may invite (`Access.toInvite`), invite an address with
 * a role, see the workspace's pending invitations, send one again, revoke
 * one; for the person invited, read the invitation, accept it or decline
 * it.
 *
 * **Who may answer one.** Only the account whose address the invitation
 * went to, once that address is confirmed with a code. The link in the
 * mail proves nothing (anyone can be sent it); the code proves the
 * mailbox. To anyone else an invitation does not exist: another account
 * is answered `InvitationNotFound`, exactly as for an identifier that
 * never was, so guessing at identifiers says nothing about whether one
 * exists, who sent it, or to which workspace. An account whose address is
 * not confirmed is answered `AddressNotConfirmed` whatever it asks about,
 * before anything is looked up, so that says nothing either. The person
 * invited is told where theirs stands: pending, or expired, revoked,
 * accepted or declined, which they alone could have caused or been told.
 *
 * **Mail.** An invitation is mailed to its address with one link, to the
 * dashboard's screen for it. At most three invitation mails go to one
 * address an hour, whoever sends them (`InvitationMails`): a fourth
 * invitation, or sending one again, is refused with `InvitedRecently`
 * before anything changes. A mail that could not be sent leaves the
 * invitation standing, says so (`mail: "failed"`) and can be sent again.
 *
 * Inviting an address that has a pending invitation replaces it (a new
 * identifier, a new role, 7 days). Inviting a member is refused. One rule
 * holds for replacing, sending again and revoking: only someone who may
 * give a pending invitation's role may act on it. A member who may invite
 * only as high as their own role does not see, send again or revoke an
 * invitation that gives more (to them it is not there), and inviting its
 * address is refused (`Forbidden`) before anything is written, so an
 * admin cannot cancel an owner's invitation by inviting the address as a
 * member. The replacing revokes exactly the invitations that were read and
 * checked, by identifier, and the sign-in system makes no invitation while
 * another is pending for the address, so one made between the read and
 * the write stands, and the invite is `InvitedMeanwhile`. Sending again
 * extends exactly the invitation checked, by identifier, only while it is
 * still pending with the role checked; otherwise nothing changes, nothing
 * is mailed, and it is `InvitationNotFound`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { WorkspaceInvitation } from "../domain/AccountMail.ts";
import type { EmailAddress } from "../domain/AllowedAddress.ts";
import {
  AcceptedInvitation,
  type InvitationId,
  InvitationState,
  invitationLifetime,
  invitationLink,
  type MailSent,
  PendingInvitation,
  ReceivedInvitation,
  SentInvitation,
  stateOf,
} from "../domain/Invitation.ts";
import { normalizeAddress } from "../domain/Operator.ts";
import type { Principal } from "../domain/Principal.ts";
import { Workspace, type WorkspaceId } from "../domain/Workspace.ts";
import { mayGive, type WorkspaceRole } from "../domain/WorkspaceRole.ts";
import { Access, type Forbidden } from "./Access.ts";
import {
  type AddressNotInvitable,
  InvitationRepository,
  type InvitedMeanwhile,
  type StoredInvitation,
} from "./InvitationRepository.ts";
import { InvitationMails, type InvitedRecently } from "./InvitationMails.ts";

/** The most pending invitations a workspace's list returns. */
export const maxPendingListed = 200;

/**
 * No invitation by this identifier for this caller: it was never made,
 * or it is another account's, or (to a workspace's member) another
 * workspace's or one that is no longer pending. The cases are never told
 * apart.
 */
export class InvitationNotFound extends Schema.TaggedError<InvitationNotFound>()(
  "InvitationNotFound",
  { message: Schema.String },
) {}

/** The invitation is the caller's, and can no longer be answered. */
export class InvitationNotPending extends Schema.TaggedError<InvitationNotPending>()(
  "InvitationNotPending",
  { state: InvitationState, message: Schema.String },
) {}

/** The address invited already belongs to a member of the workspace. */
export class AlreadyMember extends Schema.TaggedError<AlreadyMember>()(
  "AlreadyMember",
  { message: Schema.String },
) {}

/**
 * The caller's address is not confirmed, so no invitation is answered to
 * it: whatever was asked about, before anything is looked up.
 */
export class AddressNotConfirmed extends Schema.TaggedError<AddressNotConfirmed>()(
  "AddressNotConfirmed",
  { message: Schema.String },
) {}

const notFound = new InvitationNotFound({
  message: "There is no invitation here for this account.",
});
const notInWorkspace = new InvitationNotFound({
  message: "This workspace has no pending invitation by that identifier.",
});
const notConfirmed = new AddressNotConfirmed({
  message: "Confirm your email address before answering an invitation.",
});
const alreadyMember = new AlreadyMember({
  message: "Someone with this address is already a member of the workspace.",
});

const noLonger = (state: InvitationState): InvitationNotPending =>
  new InvitationNotPending({
    state,
    message:
      state === "expired"
        ? "This invitation has expired. Ask for another."
        : state === "accepted"
          ? "This invitation was already accepted."
          : state === "rejected"
            ? "This invitation was declined."
            : "This invitation was revoked.",
  });

/** A stored invitation as its workspace lists it. */
const pendingOf = (stored: StoredInvitation): PendingInvitation =>
  new PendingInvitation({
    id: stored.id,
    email: stored.email,
    role: stored.role,
    invitedBy: stored.invitedBy,
    createdAt: stored.createdAt,
    expiresAt: stored.expiresAt,
  });

export class Invitations extends Context.Service<
  Invitations,
  {
    /**
     * Invites an address to a workspace with a role, replacing a pending
     * invitation it had there, and mails it.
     */
    readonly invite: (
      principal: Principal,
      workspaceId: WorkspaceId,
      input: { readonly email: EmailAddress; readonly role: WorkspaceRole },
    ) => Effect.Effect<
      SentInvitation,
      | Forbidden
      | AlreadyMember
      | InvitedRecently
      | InvitedMeanwhile
      | AddressNotInvitable
      | PersistenceError
    >;

    /** A workspace's pending invitations, newest first. */
    readonly pending: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<
      ReadonlyArray<PendingInvitation>,
      Forbidden | PersistenceError
    >;

    /** Mails a pending invitation again, and gives it 7 days from now. */
    readonly sendAgain: (
      principal: Principal,
      workspaceId: WorkspaceId,
      id: InvitationId,
    ) => Effect.Effect<
      SentInvitation,
      Forbidden | InvitationNotFound | InvitedRecently | PersistenceError
    >;

    /** Revokes a pending invitation: its link stops working. */
    readonly revoke: (
      principal: Principal,
      workspaceId: WorkspaceId,
      id: InvitationId,
    ) => Effect.Effect<void, Forbidden | InvitationNotFound | PersistenceError>;

    /** The invitation, to the account it was sent to. */
    readonly read: (
      principal: Principal,
      id: InvitationId,
    ) => Effect.Effect<
      ReceivedInvitation,
      Forbidden | AddressNotConfirmed | InvitationNotFound | PersistenceError
    >;

    /** Joins the workspace with the invitation's role. */
    readonly accept: (
      principal: Principal,
      id: InvitationId,
    ) => Effect.Effect<
      AcceptedInvitation,
      | Forbidden
      | AddressNotConfirmed
      | InvitationNotFound
      | InvitationNotPending
      | PersistenceError
    >;

    /** Declines the invitation: its link stops working. */
    readonly decline: (
      principal: Principal,
      id: InvitationId,
    ) => Effect.Effect<
      void,
      | Forbidden
      | AddressNotConfirmed
      | InvitationNotFound
      | InvitationNotPending
      | PersistenceError
    >;
  }
>()("@durablehooks/tenancy/application/Invitations") {
  static readonly layer = Layer.effect(
    Invitations,
    Effect.gen(function* () {
      const access = yield* Access;
      const repository = yield* InvitationRepository;
      const mails = yield* InvitationMails;

      /** An invitation just written, read back: it must be there. */
      const written = (id: InvitationId) =>
        Effect.flatMap(repository.find(id), (found) =>
          Option.match(found, {
            onNone: () =>
              Effect.die(new Error("an invitation just made was not found")),
            onSome: Effect.succeed,
          }),
        );

      /**
       * Writes an invitation with `write` under a reserved mail, then
       * mails it. The reservation is given back if the write fails.
       */
      const mailed = <E>(
        email: string,
        write: Effect.Effect<InvitationId, E>,
      ) =>
        Effect.gen(function* () {
          const reservation = yield* mails.reserve(email);
          const stored = yield* Effect.flatMap(write, written).pipe(
            Effect.onError(() => reservation.release),
          );
          const mail: MailSent = yield* reservation
            .send(
              new WorkspaceInvitation({
                to: stored.email,
                workspace: stored.workspaceName,
                inviter: {
                  name: stored.invitedBy.name,
                  email: stored.invitedBy.email,
                },
                role: stored.role,
                link: invitationLink(mails.dashboard, stored.id, stored.email),
              }),
            )
            .pipe(
              Effect.as("sent" as const),
              Effect.catch((error) =>
                Effect.logWarning(
                  "an invitation could not be mailed",
                  error,
                ).pipe(Effect.as("failed" as const)),
              ),
            );
          return new SentInvitation({ invitation: pendingOf(stored), mail });
        });

      /**
       * A pending invitation of this workspace that a member with `role`
       * may see, or `InvitationNotFound`.
       */
      const pendingInWorkspace = (
        workspaceId: WorkspaceId,
        role: WorkspaceRole,
        id: InvitationId,
      ) =>
        Effect.gen(function* () {
          const found = yield* repository.find(id);
          const now = yield* DateTime.now;
          if (
            Option.isNone(found) ||
            found.value.workspaceId !== workspaceId ||
            stateOf(found.value.status, found.value.expiresAt, now) !==
              "pending" ||
            !mayGive(role, found.value.role)
          ) {
            return yield* notInWorkspace;
          }
          return found.value;
        });

      /**
       * The caller's own invitation: a person, confirmed, whose address it
       * was sent to. Anything else is not found.
       */
      const own = (principal: Principal, id: InvitationId) =>
        Effect.gen(function* () {
          const person = yield* access.asPerson(principal);
          const recipient = yield* repository.recipient(person.userId);
          if (Option.isNone(recipient)) {
            return yield* notFound;
          }
          if (!recipient.value.confirmed) {
            return yield* notConfirmed;
          }
          const found = yield* repository.find(id);
          if (
            Option.isNone(found) ||
            found.value.email !== normalizeAddress(recipient.value.email)
          ) {
            return yield* notFound;
          }
          const state = stateOf(
            found.value.status,
            found.value.expiresAt,
            yield* DateTime.now,
          );
          return { invitation: found.value, state };
        });

      /** The caller's own invitation, still pending. */
      const ownPending = (principal: Principal, id: InvitationId) =>
        Effect.flatMap(own(principal, id), ({ invitation, state }) =>
          state === "pending"
            ? Effect.succeed(invitation)
            : Effect.fail(noLonger(state)),
        );

      const invite = Effect.fn("Invitations.invite")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
        input: { readonly email: EmailAddress; readonly role: WorkspaceRole },
      ) {
        const email = normalizeAddress(input.email);
        // What this would replace, so that one with a role above the
        // caller's is refused before anything is reserved or written.
        const replacing = yield* repository.pendingFor(
          workspaceId,
          email,
          yield* DateTime.now,
        );
        yield* access.toInvite(
          principal,
          workspaceId,
          input.role,
          replacing.map((invitation) => invitation.role),
        );
        if (yield* repository.isMemberAddress(workspaceId, email)) {
          return yield* alreadyMember;
        }
        return yield* mailed(
          email,
          repository.invite({
            workspaceId,
            email,
            role: input.role,
            // Exactly what was checked: one made since is left standing.
            replacing: replacing.map((invitation) => invitation.id),
          }),
        );
      });

      const pending = Effect.fn("Invitations.pending")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        const { role } = yield* access.toManageInvitations(
          principal,
          workspaceId,
        );
        const listed = yield* repository.pendingIn(
          workspaceId,
          yield* DateTime.now,
          maxPendingListed,
        );
        return listed.filter((invitation) => mayGive(role, invitation.role));
      });

      const sendAgain = Effect.fn("Invitations.sendAgain")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
        id: InvitationId,
      ) {
        const { role } = yield* access.toManageInvitations(
          principal,
          workspaceId,
        );
        const stored = yield* pendingInWorkspace(workspaceId, role, id);
        const expiresAt = DateTime.addDuration(
          yield* DateTime.now,
          invitationLifetime,
        );
        return yield* mailed(
          stored.email,
          repository
            .sendAgain({
              id: stored.id,
              workspaceId,
              role: stored.role,
              expiresAt,
            })
            .pipe(
              // Only the invitation checked, still as it was checked: one
              // revoked, answered or replaced since is not extended, and
              // nothing is mailed.
              Effect.flatMap((written) =>
                written ? Effect.succeed(stored.id) : notInWorkspace,
              ),
            ),
        );
      });

      const revoke = Effect.fn("Invitations.revoke")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
        id: InvitationId,
      ) {
        const { role } = yield* access.toManageInvitations(
          principal,
          workspaceId,
        );
        yield* pendingInWorkspace(workspaceId, role, id);
        yield* repository.revoke(id);
      });

      const read = Effect.fn("Invitations.read")(function* (
        principal: Principal,
        id: InvitationId,
      ) {
        const { invitation, state } = yield* own(principal, id);
        return new ReceivedInvitation({
          id: invitation.id,
          email: invitation.email,
          workspace: {
            id: invitation.workspaceId,
            name: invitation.workspaceName,
          },
          invitedBy: {
            name: invitation.invitedBy.name,
            email: invitation.invitedBy.email,
          },
          role: invitation.role,
          state,
          expiresAt: invitation.expiresAt,
        });
      });

      const accept = Effect.fn("Invitations.accept")(function* (
        principal: Principal,
        id: InvitationId,
      ) {
        const invitation = yield* ownPending(principal, id);
        yield* repository.accept(id);
        return new AcceptedInvitation({
          workspace: new Workspace({
            id: invitation.workspaceId,
            name: invitation.workspaceName,
          }),
          role: invitation.role,
        });
      });

      const decline = Effect.fn("Invitations.decline")(function* (
        principal: Principal,
        id: InvitationId,
      ) {
        yield* ownPending(principal, id);
        yield* repository.decline(id);
      });

      return Invitations.of({
        invite,
        pending,
        sendAgain,
        revoke,
        read,
        accept,
        decline,
      });
    }),
  );
}
