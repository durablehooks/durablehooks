/**
 * How sending an alert can fail, as the alerter decides what to do with
 * its message: try again later, or give it up.
 *
 * - `NotSentNow`: whatever was to take it could not now (a webhook that
 *   timed out or answered 5xx or 429, mail the sender would not take, the
 *   environment or the directory out of reach). The message is tried
 *   again, a few times.
 * - `Refused`: it never will be (a webhook that answered 4xx, an address
 *   the deployment does not post to). The message is given up at once.
 *
 * Either says why in words that never carry the webhook's address, a
 * member's, or anything of the alert's content: they are logged.
 */
import { Schema } from "effect";

export class NotSentNow extends Schema.TaggedError<NotSentNow>()("NotSentNow", {
  reason: Schema.String,
}) {}

export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {}
