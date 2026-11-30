/**
 * A person with an account, as an operator sees them: who they are, how
 * many workspaces they are in, whether they are disabled, and when they were
 * last active. Accounts are the sign-in system's; this is only ever read
 * from its tables, beside the one record of ours that disables one.
 *
 * What an operator is shown of a session is when it began and ends and what
 * program holds it. Never its token, which would let them act as the person.
 */
import { Schema } from "effect";
import { EnvironmentEntry } from "./EnvironmentEntry.ts";
import { UserId } from "./UserId.ts";
import { WorkspaceId } from "./Workspace.ts";

export class Person extends Schema.Class<Person>(
  "@durablehooks/tenancy/Person",
)({
  id: UserId,
  name: Schema.String,
  email: Schema.String,
  createdAt: Schema.DateTimeUtc,
  workspaceCount: Schema.Int,
  /** When an operator disabled the account; `null` if it is not. */
  disabledAt: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * When the newest of the person's sessions was last brought up to
   * date. The sign-in system does that at most once a day per session,
   * so this is accurate to a day. `null` with no session at all, as
   * after their sessions are ended.
   */
  lastActiveAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/**
 * A workspace a person is in, their role there, and its environments, so
 * an operator goes from a person to what they work on in one step.
 */
export class PersonWorkspace extends Schema.Class<PersonWorkspace>(
  "@durablehooks/tenancy/PersonWorkspace",
)({
  workspaceId: WorkspaceId,
  name: Schema.String,
  /** The sign-in system's name for it: `owner`, `admin` or `member`. */
  role: Schema.String,
  /** Oldest first. */
  environments: Schema.Array(EnvironmentEntry),
}) {}

/** One of a person's sessions: a browser, or a terminal `dh login` signed in. */
export class PersonSession extends Schema.Class<PersonSession>(
  "@durablehooks/tenancy/PersonSession",
)({
  createdAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
  /** What the program said it was when the session began, if anything. */
  userAgent: Schema.NullOr(Schema.String),
}) {}

/** A person, with their workspaces and their sessions. */
export class PersonDetail extends Schema.Class<PersonDetail>(
  "@durablehooks/tenancy/PersonDetail",
)({
  person: Person,
  workspaces: Schema.Array(PersonWorkspace),
  /** Newest first. */
  sessions: Schema.Array(PersonSession),
}) {}

/** The most sessions a person's detail lists. */
export const maxSessions = 100;
