/**
 * The volume scenario: most of what Acme sends. A plain event to one
 * destination that answers 200 at once, so its first attempt settles it.
 * Its arrivals are checked for every event; the service's API is read for
 * one in `ACME_STEADY_SAMPLE`, to stay inside the budget of fetches.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const steady: Scenario = {
  name: "steady",
  expects: "Delivered on its first attempt, within seconds of being sent.",
  perHour: 360,
  source: "steady",
  provider: "stripe",
  body: () => "json",
  receivers: [
    { name: "steady", answers: new Fixed({ answers: [], then: at(200) }) },
  ],
  replay: false,
  sampled: true,
};
