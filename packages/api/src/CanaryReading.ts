/** Shared results for the notifier and the control plane. */
import { Schema } from "effect";
import { CanaryReport } from "./Canary.ts";
/**
 * The canary's report, as the admin Worker read it just now; `report` is
 * `null` when the deployment has no canary to read
 * (`DURABLEHOOKS_CANARY_URL` is not set), which is not an error.
 */
export class CanaryReading extends Schema.Class<CanaryReading>(
  "@durablehooks/api/CanaryReading",
)({
  report: Schema.NullOr(CanaryReport),
}) {}

/** The deployment has no canary: there are no events to list or show. */
export class CanaryNotConfigured extends Schema.TaggedError<CanaryNotConfigured>()(
  "CanaryNotConfigured",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/**
 * The deployment has a canary, and it could not be read: it did not answer
 * (`unreachable`), it refused the token the control plane holds
 * (`refused`), what it said is not a report this control plane can read
 * (`unreadable`: the two are deployed apart, and one may be ahead), or,
 * asked to run, it has no way to be (`unsupported`: a canary older than
 * runs). Nothing is known about the service from this; asking again later
 * may work. Of a run that was `unreachable` or `unreadable`, whether the
 * canary sent anything is not known: its events will say.
 */
export class CanaryUnreadable extends Schema.TaggedError<CanaryUnreadable>()(
  "CanaryUnreadable",
  {
    reason: Schema.Literals([
      "unreachable",
      "refused",
      "unreadable",
      "unsupported",
    ]),
    message: Schema.String,
  },
  { httpApiStatus: 502 },
) {}
