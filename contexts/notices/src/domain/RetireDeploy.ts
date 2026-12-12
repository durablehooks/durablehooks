/**
 * A cleanup request on the notices queue when the control database could
 * not record a pending edit. It carries no deploy result or message text.
 * Only the matching stored start can be moved to the cron job's work.
 */
import { Schema } from "effect";
import { SlackRef } from "./SlackRef.ts";

export class RetireDeploy extends Schema.TaggedClass<RetireDeploy>()(
  "RetireDeploy",
  { runId: Schema.NonEmptyString, ref: SlackRef },
) {}
