/**
 * Which of the operator log's suspends is the one an environment is
 * suspended by now.
 *
 * The newest suspend in the log is not always it. Suspending an
 * environment that is already suspended keeps the time it was first
 * suspended, and writes a newer row; and a suspend can pause the object
 * and then fail to write the directory's copy, so its row says `failed`
 * while the pause it made is real. So the row is picked by time, not by
 * its place or its outcome: the object stamps the pause while that row's
 * action runs, between the row's start and its end.
 *
 * The row is stamped by the admin Worker and the pause by the object, on
 * clocks that can differ by a moment, so a row whose action ran within a
 * second of the pause may also be it. When more than one row fits, the
 * one that made the pause cannot be told from a repeat of it, and none is
 * named: a screen that named the wrong one would send whoever is handling
 * an incident to the wrong operator and the wrong reason.
 */
import type { OperatorAction } from "@durablehooks/tenancy/domain/OperatorAction";
import { DateTime, Duration } from "effect";

/** How many of an environment's newest suspends are read to find it among. */
export const suspendsRead = 10;

/** How far apart the admin Worker's clock and the object's may be. */
const skew = Duration.seconds(1);

/**
 * The longest a suspend runs, for a row whose end was never recorded: far
 * longer than a request to a Worker lasts.
 */
const longest = Duration.minutes(1);

/** Whether `since` is while the action ran, give or take `slack`. */
const ranAt = (
  action: OperatorAction,
  since: DateTime.Utc,
  slack: Duration.Duration,
): boolean => {
  const from = DateTime.subtractDuration(action.at, slack);
  const until = DateTime.addDuration(
    action.endedAt ?? DateTime.addDuration(action.at, longest),
    slack,
  );
  return DateTime.between(since, { minimum: from, maximum: until });
};

/** The one item, or `undefined` for none and for several. */
const only = <A>(items: ReadonlyArray<A>): A | undefined =>
  items.length === 1 ? items[0] : undefined;

/**
 * The suspend that made the pause begun at `since`, among an environment's
 * suspends: the one that was running then, by the clocks as they are or,
 * failing that, give or take their difference. `undefined` when none
 * could have, and when more than one could.
 */
export const suspendedBy = (
  suspends: ReadonlyArray<OperatorAction>,
  since: DateTime.Utc,
): OperatorAction | undefined => {
  const exact = suspends.filter((each) => ranAt(each, since, Duration.zero));
  return exact.length > 0
    ? only(exact)
    : only(suspends.filter((each) => ranAt(each, since, skew)));
};
