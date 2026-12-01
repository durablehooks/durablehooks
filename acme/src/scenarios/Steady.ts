/**
 * Steady: the plainest event. One destination that answers 200 at once, so
 * its first attempt settles it, and the service's API must say so.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const steady: Scenario = {
  name: "steady",
  expects: "Delivered on its first attempt, within seconds of being sent.",
  source: "steady",
  provider: "stripe",
  body: () => "json",
  receivers: [
    { name: "steady", answers: new Fixed({ answers: [], then: at(200) }) },
  ],
  replay: false,
};
