/**
 * The operator audit (docs/notices.md): each action an operator took, and
 * each sign-in to the control plane, told to whoever runs the service once
 * it has ended. This is the operator log's listener
 * (`OperatorLogListener`, tenancy's) on the `Notices` port (the notices
 * context's): the admin Worker joins the two contexts here, since neither
 * may import the other.
 *
 * A notice is copied from the log's row field by field: who, what, to
 * what, the reason the operator typed for the log, how it ended, and
 * whether that end was written. Slack settings omit the target and reason.
 * Nothing else of the request goes with it,
 * and the row holds nothing of a tenant's webhooks. A sign-in is told
 * apart by its action's name (`OperatorAction.signIn` with the password,
 * `passkeySignIn` with a passkey); every other action is `OperatorActed`,
 * so one added later is told with no change here.
 *
 * Sending never fails and is bounded (`QueuedNotices`), and the log logs
 * and drops anything its listener does wrong, so an operator's action is
 * never failed, nor held up for more than a moment, by a notice.
 */
import { chooseAction } from "@durablehooks/notices/domain/SlackChannels";
import { Notices } from "@durablehooks/notices/application/Notices";
import {
  type Notice,
  OperatorActed,
  OperatorSignedIn,
} from "@durablehooks/notices/domain/Notice";
import {
  type EndedAction,
  OperatorLogListener,
} from "@durablehooks/tenancy/application/OperatorLogListener";
import * as OperatorAction from "@durablehooks/tenancy/domain/OperatorAction";
import { Effect, Layer } from "effect";

/**
 * The notice an ended action is told as, or null for a row that has not
 * ended, which the log never gives its listener.
 */
export const noticeOf = (ended: EndedAction): Notice | null => {
  const { action, recorded } = ended;
  const outcome = action.outcome;
  if (outcome === "started") {
    return null;
  }
  if (
    action.action === OperatorAction.signIn ||
    action.action === OperatorAction.passkeySignIn
  ) {
    return new OperatorSignedIn({
      entryId: action.id,
      email: action.operatorEmail,
      operatorId: action.operatorUserId,
      way:
        action.action === OperatorAction.passkeySignIn ? "passkey" : "password",
      outcome,
      recorded,
      at: action.at,
    });
  }
  // Default can be public. The log alone keeps private route names and
  // the operator's reason, which may mention those channels too.
  const choosing = action.action === chooseAction;
  return new OperatorActed({
    entryId: action.id,
    operatorEmail: action.operatorEmail,
    action: action.action,
    target:
      choosing || action.target === null
        ? null
        : {
            kind: action.target.kind,
            id: action.target.id,
            ...(action.target.label === undefined
              ? {}
              : { label: action.target.label }),
          },
    reason: choosing ? null : action.reason,
    outcome,
    recorded,
    at: action.at,
  });
};

/** The operator log's listener, sending each ended action as a notice. */
export const layer = Layer.effect(
  OperatorLogListener,
  Effect.gen(function* () {
    const notices = yield* Notices;
    return {
      ended: (ended: EndedAction) => {
        const notice = noticeOf(ended);
        return notice === null ? Effect.void : notices.send(notice);
      },
    };
  }),
);
