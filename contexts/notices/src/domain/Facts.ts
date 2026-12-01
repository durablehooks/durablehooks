/**
 * What the notifier looked up about a notice before wording it: whatever
 * makes it read well that its producer could not cheaply know when it sent
 * it. Every field is optional, and one that is missing is left out of the
 * words, never guessed: a lookup that fails still posts the notice.
 *
 * Later kinds add the fields they need here, each optional, so the kinds
 * already worded do not change for them.
 */
import { Schema } from "effect";

/**
 * An environment as the directory has it, for a notice that names one by
 * its identifier alone (an environment's object knows nothing else).
 */
export class EnvironmentFacts extends Schema.Class<EnvironmentFacts>(
  "@durablehooks/notices/EnvironmentFacts",
)({
  name: Schema.String,
  slug: Schema.String,
  workspaceId: Schema.String,
  /** Its workspace's name, if the directory still has the workspace. */
  workspaceName: Schema.optionalKey(Schema.String),
  /** Whether it is a member's local environment (`localTo`). */
  local: Schema.Boolean,
  /** When it was made: the notice says how long it took to get here. */
  createdAt: Schema.DateTimeUtc,
}) {}

export class Facts extends Schema.Class<Facts>("@durablehooks/notices/Facts")({
  /**
   * For a new workspace: whether it is the oldest of its creator's
   * workspaces, so the first they belong to.
   */
  firstWorkspace: Schema.optionalKey(Schema.Boolean),
  /**
   * For a notice about an environment: the directory's record of it.
   * Missing when the directory does not have it (deleted, or sign-in off,
   * where there is no directory) or could not be read. For an operator's
   * action, the environment it was done to, or whose API key it was.
   */
  environment: Schema.optionalKey(EnvironmentFacts),
  /** For an operator's action on a person: their address. */
  personEmail: Schema.optionalKey(Schema.String),
  /** For an operator's action on a workspace: its name. */
  workspaceName: Schema.optionalKey(Schema.String),
  /**
   * For an operator's action or sign-in: the control plane's Log, narrowed
   * to the thing's history (or the operator's sign-ins). Missing when the
   * notifier was not told where the control plane is.
   */
  logUrl: Schema.optionalKey(Schema.String),
}) {
  /** Nothing looked up. */
  static readonly none = new Facts({});
}
