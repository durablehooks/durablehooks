/**
 * Retry: the destination fails twice, then succeeds. Each retry must arrive
 * inside its wait (not before it, and not later than the wait, its jitter
 * and the slack), and the third attempt settles it.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const retry: Scenario = {
  name: "retry",
  expects:
    "Answered 500 twice, it is retried after each wait and delivered on the third attempt.",
  perHour: 30,
  source: "retry",
  provider: "stripe",
  body: () => "json",
  receivers: [
    {
      name: "retry",
      answers: new Fixed({ answers: [at(500), at(500)], then: at(200) }),
    },
  ],
  replay: false,
  sampled: false,
};
