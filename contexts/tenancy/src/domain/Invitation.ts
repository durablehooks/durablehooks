/**
 * An invitation to join a workspace, as its workspace and the person
 * invited see it. Invitations are the sign-in system's (its organization
 * plugin's `invitation` table), like workspaces and members, so this is
 * only ever read; making, revoking, accepting and declining one is the
 * sign-in system's to do (`InvitationRepository`).
 *
 * An invitation is pending until it is accepted, declined (`rejected`, in
 * the sign-in system's word) or revoked (`canceled`), and lasts 7 days:
 * a pending one past its time is `expired`, which nothing stores. One
 * address has at most one pending invitation to a workspace: inviting it
 * again replaces the one it had.
 *
 * Its identifier is the sign-in system's, a long random string, and is
 * what the link in the mail carries. It proves nothing: only the account
 * with the invited address, confirmed, may see or answer an invitation
 * (`Invitations`).
 */
import { DateTime, Duration, Schema } from "effect";
import { UserId } from "./UserId.ts";
import { Workspace, WorkspaceId } from "./Workspace.ts";
import { WorkspaceRole } from "./WorkspaceRole.ts";

/** How long an invitation can be accepted, from when it was last sent. */
export const invitationLifetime = Duration.days(7);

/** The sign-in system's identifier for an invitation, as a link carries it. */
export const InvitationId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/, {
    message: "Expected an invitation's identifier",
  }),
).pipe(Schema.brand("InvitationId"));
export type InvitationId = typeof InvitationId.Type;

/** What the sign-in system stores of where an invitation stands. */
export const StoredStatus = Schema.Literals([
  "pending",
  "accepted",
  "rejected",
  "canceled",
]);
export type StoredStatus = typeof StoredStatus.Type;

/** Where an invitation stands now: what is stored, and whether time ran out. */
export const InvitationState = Schema.Literals([
  "pending",
  "expired",
  "accepted",
  "rejected",
  "canceled",
]);
export type InvitationState = typeof InvitationState.Type;

/** A pending invitation whose time is up is expired; nothing else changes. */
export const stateOf = (
  status: StoredStatus,
  expiresAt: DateTime.Utc,
  now: DateTime.Utc,
): InvitationState =>
  status === "pending" && !DateTime.isGreaterThan(expiresAt, now)
    ? "expired"
    : status;

/** Who sent an invitation: a member of the workspace, when they sent it. */
export const Inviter = Schema.Struct({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
});
export type Inviter = typeof Inviter.Type;

/** A pending invitation, as the workspace it is to lists it. */
export class PendingInvitation extends Schema.Class<PendingInvitation>(
  "@durablehooks/tenancy/PendingInvitation",
)({
  id: InvitationId,
  /** The address invited, in lower case. */
  email: Schema.String,
  role: WorkspaceRole,
  invitedBy: Inviter,
  createdAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
}) {}

/** An invitation as the person invited sees it, whatever became of it. */
export class ReceivedInvitation extends Schema.Class<ReceivedInvitation>(
  "@durablehooks/tenancy/ReceivedInvitation",
)({
  id: InvitationId,
  email: Schema.String,
  workspace: Schema.Struct({ id: WorkspaceId, name: Schema.String }),
  invitedBy: Schema.Struct({ name: Schema.String, email: Schema.String }),
  role: WorkspaceRole,
  state: InvitationState,
  expiresAt: Schema.DateTimeUtc,
}) {}

/**
 * Whether the mail with an invitation went: `failed` when it could not be
 * handed to the sender. The invitation stands either way, and can be sent
 * again.
 */
export const MailSent = Schema.Literals(["sent", "failed"]);
export type MailSent = typeof MailSent.Type;

/** An invitation just made or sent again, and whether its mail went. */
export class SentInvitation extends Schema.Class<SentInvitation>(
  "@durablehooks/tenancy/SentInvitation",
)({
  invitation: PendingInvitation,
  mail: MailSent,
}) {}

/** An invitation accepted: the workspace joined, and the role it gave. */
export class AcceptedInvitation extends Schema.Class<AcceptedInvitation>(
  "@durablehooks/tenancy/AcceptedInvitation",
)({
  workspace: Workspace,
  role: WorkspaceRole,
}) {}

/**
 * The dashboard's screen for one invitation: what the link in its mail
 * opens, with the address it went to, which is no secret (the mail went
 * there), so the screen can say which account to sign in or up with.
 */
export const invitationLink = (
  dashboard: string,
  id: InvitationId,
  email: string,
): string =>
  `${dashboard}/app/invitations/${encodeURIComponent(id)}?email=${encodeURIComponent(email)}`;

/** The dashboard's sign-up, for an address an operator let in. */
export const signUpLink = (dashboard: string, email: string): string =>
  `${dashboard}/app/sign-up?email=${encodeURIComponent(email)}`;
