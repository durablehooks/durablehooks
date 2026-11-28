/**
 * A person as a member of a workspace: who they are, and what they may do
 * in it. Members are the sign-in system's, like workspaces, so this is only
 * ever read.
 */
import { Schema } from "effect";
import { UserId } from "./UserId.ts";

export class Member extends Schema.Class<Member>(
  "@durablehooks/tenancy/Member",
)({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
  /** The sign-in system's name for it: `owner`, `admin` or `member`. */
  role: Schema.String,
  joinedAt: Schema.DateTimeUtc,
}) {}

/** The most members a workspace's list returns. */
export const maxMembers = 200;
