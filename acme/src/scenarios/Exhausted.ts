/**
 * Exhausted: the destination never succeeds. The service must make every
 * attempt its schedule has, each after its wait, and then fail the
 * delivery: about a day under the documented schedule, so one an hour.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const exhausted: Scenario = {
  name: "exhausted",
  expects:
    "Never answered with success, it is attempted after every wait of the schedule and then failed.",
  perHour: 1,
  source: "exhausted",
  provider: "stripe",
  body: () => "json",
  receivers: [
    { name: "exhausted", answers: new Fixed({ answers: [], then: at(500) }) },
  ],
  replay: false,
  sampled: false,
};
