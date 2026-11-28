/**
 * What the control plane says about when a person was last active. The
 * sign-in system brings a session up to date at most once a day, so the
 * time it gives is accurate to a day: this never claims more, and says
 * "within the last day" where a clock would say "3m ago".
 *
 * A pure function, so a view shows the same words for the same person.
 */
import { DateTime } from "effect";
import * as Format from "#lib/format";

const day = 86_400_000;

/** When a person was last active, as honestly as it is known. */
export const lastActive = (
  now: DateTime.Utc,
  at: DateTime.Utc | null,
): string =>
  at === null
    ? "No session"
    : DateTime.toEpochMillis(now) - DateTime.toEpochMillis(at) < day
      ? "Within the last day"
      : Format.ago(now, at);

/** What "last active" means, for a pointer that rests on it. */
export const lastActiveMeans =
  "When their newest session was last brought up to date, which the sign-in system does at most once a day.";
