/**
 * The spans of time the control plane offers, as ranges: the last 24
 * hours by the hour, and the last 7 or 30 UTC days by the day. Each ends
 * with the hour or the day `now` falls in, so the newest step is the one
 * still filling.
 *
 * Only the control plane thinks in windows. The reads take a range
 * (`UsageRange.ts`), so a billing period uses the same reads with its own.
 */
import { DateTime, Schema } from "effect";
import * as Day from "./Day.ts";
import * as Hour from "./Hour.ts";
import { stepMillis, UsageRange } from "./UsageRange.ts";

export const UsageWindow = Schema.Literals(["24h", "7d", "30d"]);
export type UsageWindow = typeof UsageWindow.Type;

/** The range a window covers at `now`, and the grain it is read at. */
export const rangeOf = (window: UsageWindow, now: DateTime.Utc): UsageRange => {
  const [grain, steps, start] =
    window === "24h"
      ? (["hour", 24, Hour.millisOf(now)] as const)
      : (["day", window === "7d" ? 7 : 30, Day.millisOf(now)] as const);
  const step = stepMillis(grain);
  const until = start + step;
  return new UsageRange({
    from: DateTime.makeUnsafe(until - steps * step),
    until: DateTime.makeUnsafe(until),
    grain,
  });
};
