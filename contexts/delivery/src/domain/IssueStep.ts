/**
 * What an attempt does to its destination's issues, decided here and
 * stored in the same transaction as the attempt (`settle`): every attempt
 * takes this one path, a sender's report and the sweep giving up a
 * machine's delivery alike, so issues see every attempt the same way.
 *
 * - An attempt that succeeded resolves every issue of its destination that
 *   is not resolved (open or acknowledged), naming itself as what did.
 * - One that failed is counted in its destination's live issue of its kind
 *   (`Issue.kindOf`): another attempt failed, and another delivery
 *   affected if none of the issue's attempts was of its delivery before.
 * - With no live issue of its kind, it opens one, unless the environment
 *   is paused: nothing is sent while it is, and an attempt that was under
 *   way when it was paused counts in an issue already open but opens none.
 *
 * A resolved issue is never opened again: it is not live, so a failure of
 * its kind afterwards opens a new one.
 */
import type { Attempt } from "./Attempt.ts";
import type { Delivery } from "./Delivery.ts";
import {
  failureOf,
  Issue,
  kindOf,
  type LastFailure,
  type Resolution,
} from "./Issue.ts";
import { type IssueEvent, IssueOpened, IssueResolved } from "./IssueEvent.ts";
import type { IssueId } from "./IssueId.ts";
import type { DateTime } from "effect";

/**
 * An issue of the attempt's destination that is not resolved, and whether
 * the attempt's delivery is among those it counted already.
 */
export interface LiveIssue {
  readonly issue: Issue;
  readonly hasDelivery: boolean;
}

/** What to store of issues with an attempt. */
export interface IssueStep {
  /** Issues as they now are, the one just opened included. */
  readonly saved: ReadonlyArray<Issue>;
  /**
   * The issue the attempt's delivery is new to, to be remembered among
   * those it counted, so it is counted once however often it fails.
   */
  readonly counts: IssueId | null;
  /** Issues just resolved: what they counted need not be kept. */
  readonly resolved: ReadonlyArray<IssueId>;
  /** For the change log: an issue opened or resolved. */
  readonly events: ReadonlyArray<IssueEvent>;
}

/** Nothing to store. */
export const nothing: IssueStep = {
  saved: [],
  counts: null,
  resolved: [],
  events: [],
};

export const afterAttempt = (input: {
  /** Every live issue of the attempt's destination. */
  readonly live: ReadonlyArray<LiveIssue>;
  readonly delivery: Pick<
    Delivery,
    "id" | "requestId" | "environmentId" | "destination"
  >;
  readonly attempt: Attempt;
  /** When the attempt was recorded. */
  readonly at: DateTime.Utc;
  /** The identifier an issue opened now is given. */
  readonly newId: IssueId;
  readonly paused: boolean;
}): IssueStep => {
  const { live, delivery, attempt, at } = input;
  const kind = kindOf(attempt.outcome);
  if (kind === null) {
    if (live.length === 0) {
      return nothing;
    }
    const resolution: Resolution = {
      _tag: "Delivered",
      at,
      deliveryId: delivery.id,
      requestId: delivery.requestId,
      attemptId: attempt.id,
    };
    const resolved = live.map(({ issue }) => issue.resolvedWith(resolution));
    return {
      saved: resolved,
      counts: null,
      resolved: resolved.map((issue) => issue.id),
      events: resolved.map((issue) => IssueResolved.of(issue, resolution)),
    };
  }

  const last: LastFailure = {
    deliveryId: delivery.id,
    requestId: delivery.requestId,
    attemptId: attempt.id,
    failure: failureOf(attempt.outcome),
  };
  const same = live.find(({ issue }) => issue.kind === kind);
  if (same !== undefined) {
    return {
      saved: [same.issue.failedAgain(last, at, !same.hasDelivery)],
      counts: same.hasDelivery ? null : same.issue.id,
      resolved: [],
      events: [],
    };
  }
  if (input.paused) {
    return nothing;
  }
  const opened = new Issue({
    id: input.newId,
    environmentId: delivery.environmentId,
    destination: delivery.destination,
    kind,
    state: "open",
    firstSeenAt: at,
    lastSeenAt: at,
    attemptsFailed: 1,
    deliveriesAffected: 1,
    last,
    acknowledged: null,
    resolved: null,
  });
  return {
    saved: [opened],
    counts: opened.id,
    resolved: [],
    events: [IssueOpened.of(opened)],
  };
};
