/**
 * Invitations to a workspace in the dashboard's words: the role a person
 * holds there (read off the members' list, which names each member's), the
 * roles they may give, what the answer to sending an invitation means, and
 * what became of one, said to the person it was sent to.
 *
 * Who may invite and which roles they may give are the server's rules
 * (`WorkspaceRole`), restated so the screen offers only what the server
 * would allow; the server decides all the same.
 */
import type {
  InvitationState,
  MailSent,
} from "@durablehooks/tenancy/domain/Invitation";
import type { Member } from "@durablehooks/tenancy/domain/Member";
import {
  highest,
  mayGive,
  type WorkspaceRole,
} from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Option } from "effect";

/** Every role, lowest first: the order a choice offers them in. */
export const roles: ReadonlyArray<WorkspaceRole> = ["member", "admin", "owner"];

/** A role as a label names it. */
export const roleName: Readonly<Record<WorkspaceRole, string>> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

/** A role as a sentence says it: "as an admin". */
export const asRole: Readonly<Record<WorkspaceRole, string>> = {
  owner: "an owner",
  admin: "an admin",
  member: "a member",
};

/**
 * The role the person `userId` holds in a workspace, from its members,
 * or `undefined` if they are not one of them (or hold no role this
 * dashboard knows).
 */
export const roleOf = (
  members: ReadonlyArray<Member>,
  userId: string,
): WorkspaceRole | undefined => {
  const member = members.find((each) => each.userId === userId);
  return member === undefined
    ? undefined
    : Option.getOrUndefined(highest(member.role));
};

/** The roles someone with `own` may give: none above their own. */
export const givable = (own: WorkspaceRole): ReadonlyArray<WorkspaceRole> =>
  roles.filter((role) => mayGive(own, role));

/** What the screen says once an invitation was made or sent again. */
export interface Sent {
  readonly tone: "success" | "warning";
  readonly text: string;
}

/**
 * What sending an invitation came to. The invitation stands whether or
 * not its mail went, so a mail that could not be sent is said as that,
 * with what to do about it.
 */
export const sent = (email: string, mail: MailSent, again: boolean): Sent =>
  mail === "sent"
    ? {
        tone: "success",
        text: again
          ? `The invitation was sent to ${email} again. It works for 7 days from now.`
          : `An invitation was sent to ${email}. It works for 7 days.`,
      }
    : {
        tone: "warning",
        text: `The invitation to ${email} stands, but its mail could not be sent. Send it again in a moment.`,
      };

/** Whoever sent an invitation, as a sentence names them. */
export const inviterOf = (invitedBy: {
  readonly name: string;
  readonly email: string;
}): string =>
  invitedBy.name.trim() === ""
    ? invitedBy.email
    : `${invitedBy.name} (${invitedBy.email})`;

/**
 * What the person invited is told of an invitation that can no longer be
 * answered, and what they can do about it.
 */
export const ended = (
  state: Exclude<InvitationState, "pending">,
  workspace: string,
  inviter: string,
): { readonly title: string; readonly text: string } => {
  switch (state) {
    case "expired":
      return {
        title: "This invitation has expired",
        text: `An invitation works for 7 days. Ask ${inviter} to send it again.`,
      };
    case "canceled":
      return {
        title: "This invitation was revoked",
        text: `It can no longer be accepted. If you still expect to join ${workspace}, ask ${inviter} to invite you again.`,
      };
    case "accepted":
      return {
        title: `You have joined ${workspace}`,
        text: "This invitation was accepted, so there is nothing more to do here.",
      };
    case "rejected":
      return {
        title: "You declined this invitation",
        text: `If that was a mistake, ask ${inviter} to invite you again.`,
      };
  }
};
