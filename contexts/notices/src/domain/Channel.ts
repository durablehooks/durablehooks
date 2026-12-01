/**
 * Where a notice is posted. There are two, so that what needs someone now
 * can be kept apart from what is only good to know:
 *
 * - `growth`: who signed up and got going, what was made, what operators
 *   did, the daily digest. Read when convenient.
 * - `alerts`: a check that found something wrong, errors. Read now.
 *
 * Each kind of notice names its own (`channelOf` in `Notice.ts`); which
 * Slack channel each is posted to is the deployment's setting, and alerts
 * go to the growth channel's Slack channel when it gives no other.
 */
import { Schema } from "effect";

export const Channel = Schema.Literals(["growth", "alerts"]);
export type Channel = typeof Channel.Type;
