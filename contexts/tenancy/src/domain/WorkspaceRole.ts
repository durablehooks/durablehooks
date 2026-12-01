/**
 * What a member may do in a workspace: the sign-in system's roles, which
 * are its organization plugin's defaults, since this deployment defines
 * none of its own. Whoever creates a workspace is its `owner`; an
 * `admin` may invite and revoke invitations as an owner may; a `member`
 * may do neither.
 *
 * The roles are ordered, `owner` above `admin` above `member`, so that
 * "a role above your own" means something: nobody may give one
 * (`Access.toInvite`). This is the plugin's own rule restated, that only
 * an owner may make an owner, and kept here so ours is decided before the
 * sign-in system is asked.
 *
 * The sign-in system stores a member's role as text, and allows several
 * separated by commas. A stored value is read as the highest role it
 * names (`highest`); one that names none of these is no role, and may do
 * nothing.
 */
import { Option, Schema } from "effect";

/** A role a member can hold, and an invitation can give. */
export const WorkspaceRole = Schema.Literals(["owner", "admin", "member"]);
export type WorkspaceRole = typeof WorkspaceRole.Type;

const rank: Record<WorkspaceRole, number> = { owner: 3, admin: 2, member: 1 };

const isRole = Schema.is(WorkspaceRole);

/** The highest role a stored value names, if it names one. */
export const highest = (stored: string): Option.Option<WorkspaceRole> =>
  Option.fromUndefinedOr(
    stored
      .split(",")
      .map((role) => role.trim())
      .filter(isRole)
      .sort((a, b) => rank[b] - rank[a])[0],
  );

/** Whether a member with this role may invite people and revoke invitations. */
export const mayInvite = (role: WorkspaceRole): boolean => rank[role] >= 2;

/** Whether a member with role `own` may give role `given`: never one above. */
export const mayGive = (own: WorkspaceRole, given: WorkspaceRole): boolean =>
  rank[given] <= rank[own];
