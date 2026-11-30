/**
 * A member of a workspace, as an operator sees them: who, in what role, and
 * the two marks an operator judges an account by, as `Person` has them:
 * whether it is disabled, and when it was last active. A value of the
 * domain, so the directory's port can read it in one statement.
 */
import { Schema } from "effect";
import { UserId } from "./UserId.ts";

export class WorkspaceMemberEntry extends Schema.Class<WorkspaceMemberEntry>(
  "@durablehooks/tenancy/WorkspaceMemberEntry",
)({
  userId: UserId,
  email: Schema.String,
  role: Schema.String,
  /** When an operator disabled the account; `null` if it is not. */
  disabledAt: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * When the newest of the member's sessions was last brought up to date,
   * accurate to a day; `null` with no session at all.
   */
  lastActiveAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}
