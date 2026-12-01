/**
 * Every scenario Acme runs, in the order the report lists them. Adding
 * coverage is adding a file beside this one and listing it here.
 *
 * A reference, so a test can run a few of them and the Worker all.
 *
 * `verified` and `forged` are sent only while their sources verify, which
 * Acme sets up through the API (`Target.verifying`); against a service
 * that cannot yet, they are not sent, and the report says why.
 */
import { Context } from "effect";
import type { Scenario } from "../domain/Scenario.ts";
import { exhausted } from "./Exhausted.ts";
import { fanOut } from "./FanOut.ts";
import { forged } from "./Forged.ts";
import { intact } from "./Intact.ts";
import { outage } from "./Outage.ts";
import { replay } from "./Replay.ts";
import { retry } from "./Retry.ts";
import { steady } from "./Steady.ts";
import { timeout } from "./Timeout.ts";
import { verified } from "./Verified.ts";

export const all: ReadonlyArray<Scenario> = [
  steady,
  fanOut,
  intact,
  retry,
  outage,
  timeout,
  exhausted,
  replay,
  // Last, so the minutes every scenario before them sends in stay as they
  // were (`Schedule.dueIn` shifts each by its place).
  verified,
  forged,
];

export const Scenarios = Context.Reference<ReadonlyArray<Scenario>>(
  "acme/scenarios/Scenarios",
  { defaultValue: () => all },
);
