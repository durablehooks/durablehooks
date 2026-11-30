/**
 * What the notifier looked up about a notice before wording it: whatever
 * makes it read well that its producer could not cheaply know when it sent
 * it. Every field is optional, and one that is missing is left out of the
 * words, never guessed: a lookup that fails still posts the notice.
 *
 * Later kinds add the fields they need here (an environment's name and
 * slug, its workspace's name), each optional, so the kinds already worded
 * do not change for them.
 */
import { Schema } from "effect";

export class Facts extends Schema.Class<Facts>("@durablehooks/notices/Facts")({
  /**
   * For a new workspace: whether it is the oldest of its creator's
   * workspaces, so the first they belong to.
   */
  firstWorkspace: Schema.optionalKey(Schema.Boolean),
}) {
  /** Nothing looked up. */
  static readonly none = new Facts({});
}
