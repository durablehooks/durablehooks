/**
 * Every scenario Acme runs, in the order the report lists them. Adding
 * coverage is adding a file beside this one and listing it here.
 *
 * A reference, so a test can run a few of them and the Worker all.
 */
import { Context } from "effect";
import type { Scenario } from "../domain/Scenario.ts";
import { exhausted } from "./Exhausted.ts";
import { fanOut } from "./FanOut.ts";
import { intact } from "./Intact.ts";
import { outage } from "./Outage.ts";
import { replay } from "./Replay.ts";
import { retry } from "./Retry.ts";
import { steady } from "./Steady.ts";
import { timeout } from "./Timeout.ts";

export const all: ReadonlyArray<Scenario> = [
  steady,
  fanOut,
  intact,
  retry,
  outage,
  timeout,
  exhausted,
  replay,
];

export const Scenarios = Context.Reference<ReadonlyArray<Scenario>>(
  "acme/scenarios/Scenarios",
  { defaultValue: () => all },
);
