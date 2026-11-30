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
 * action runs, so it is the newest suspend begun no later than the pause.
 * A screen that named a different row would send whoever is handling an
 * incident to the wrong operator and the wrong reason.
 */
import type { OperatorAction } from "@durablehooks/tenancy/domain/OperatorAction";
import { DateTime, Duration } from "effect";

/** How many of an environment's newest suspends are read to find it among. */
export const suspendsRead = 10;

/**
 * How far the object's clock may be behind the admin Worker's: the row is
 * stamped by one and the pause by the other.
 */
const skew = Duration.seconds(1);

/**
 * The suspend that made the pause begun at `since`, among an environment's
 * suspends, newest first; `undefined` when none of them could have.
 */
export const suspendedBy = (
  suspends: ReadonlyArray<OperatorAction>,
  since: DateTime.Utc,
): OperatorAction | undefined => {
  const latest = DateTime.addDuration(since, skew);
  return suspends.find((each) => DateTime.isLessThanOrEqualTo(each.at, latest));
};
