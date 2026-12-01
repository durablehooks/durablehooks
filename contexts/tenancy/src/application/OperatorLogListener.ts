/**
 * Who is told when an operator's action has ended: the operator log's one
 * listener, called by `OperatorLog` with the row as it ended, after its end
 * was written, or after writing it failed.
 *
 * It exists so the admin Worker can tell whoever runs the service what
 * operators did (docs/notices.md, "The operator audit") without this
 * context knowing of notices: contexts never import each other, and the
 * admin Worker joins the two, as it joins the directory to the objects.
 *
 * It is a `Context.Reference` whose default tells nobody, so every host
 * of `OperatorLog` that has no one to tell (the tests, a Worker without
 * the notices queue) needs nothing more. A listener cannot change what
 * happened: its type cannot fail, and `OperatorLog` logs and drops any
 * defect of it, so the action's result is the action's alone. It is run
 * before the action's result is given back, so it must be quick: the
 * admin Worker's puts a message on a queue, bounded to a second.
 *
 * Only actions that were done, or tried, are told: an action whose
 * `started` row could not be written was never run, and nobody is told.
 */
import { Context, Effect } from "effect";
import type { OperatorAction } from "../domain/OperatorAction.ts";

/** An action as it ended. */
export interface EndedAction {
  /**
   * The row as it ended: its outcome (never `started`), when it ended,
   * and the operator's account, filled in for a sign-in that succeeded.
   */
  readonly action: OperatorAction;
  /**
   * Whether that end was written to the log. `false` when the write
   * failed, so the log's row still says `started`.
   */
  readonly recorded: boolean;
}

export interface OperatorLogListenerShape {
  readonly ended: (ended: EndedAction) => Effect.Effect<void>;
}

export const OperatorLogListener = Context.Reference<OperatorLogListenerShape>(
  "@durablehooks/tenancy/application/OperatorLogListener",
  { defaultValue: () => ({ ended: () => Effect.void }) },
);
