/**
 * Timeout: the destination is given 2 seconds in routing, and its first
 * attempt is answered only after 5. The service must record that attempt
 * as timed out and retry it; the retry is answered at once.
 */
import { Answer, at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const timeout: Scenario = {
  name: "timeout",
  expects:
    "Its first attempt outlasts the destination's 2-second timeout, is recorded as timed out and retried, and the retry is delivered.",
  perHour: 12,
  source: "timeout",
  provider: "github",
  body: () => "json",
  receivers: [
    {
      name: "timeout",
      timeoutSeconds: 2,
      answers: new Fixed({
        answers: [new Answer({ status: 200, delaySeconds: 5 })],
        then: at(200),
      }),
    },
  ],
  replay: false,
  sampled: false,
};
