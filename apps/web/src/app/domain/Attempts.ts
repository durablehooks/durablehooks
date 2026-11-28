/**
 * What an attempt to deliver says, in words a person reads beside it.
 */
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import * as Format from "#lib/format";
import * as Json from "./Json.ts";

/**
 * Why an attempt failed, as its destination's answer says: the status's
 * reason and the first line of the body, or why nothing answered. `null`
 * for an attempt that succeeded, or a failure with nothing to say.
 */
export const why = (attempt: Attempt): string | null => {
  switch (attempt.outcome._tag) {
    case "Responded": {
      if (attempt.outcome.status >= 200 && attempt.outcome.status < 300) {
        return null;
      }
      const said = Json.text(attempt.outcome.bodyExcerpt)?.trim() ?? "";
      const reason = Format.reason(attempt.outcome.status);
      // The first line of what the destination said is usually the error.
      const line = said.split("\n")[0]?.slice(0, 160) ?? "";
      return [reason, line].filter((part) => part !== "").join(" · ") || null;
    }
    case "Unreachable":
      return attempt.outcome.reason;
    case "TimedOut":
      return `No answer after ${Format.duration(attempt.outcome.afterMillis)}`;
  }
};
