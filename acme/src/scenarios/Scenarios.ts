/**
 * Every scenario Acme runs, in the order the report lists them. Adding
 * coverage is adding a file beside this one and listing it here.
 *
 * A reference, so a test can run a few of them and the Worker all.
 *
 * `verified` and `forged` are sent only while their sources verify, which
 * Acme sets up through the API (`Target.verifying`) when a run asks for
 * them; against a service that cannot yet, a run does not send them, and
 * it and the report say why.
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
  verified,
  forged,
];

export const Scenarios = Context.Reference<ReadonlyArray<Scenario>>(
  "acme/scenarios/Scenarios",
  { defaultValue: () => all },
);
