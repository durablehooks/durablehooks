/**
 * Fan-out: one source connected to three destinations. Each event must
 * become exactly three deliveries, one to each, each delivered once.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

const ok = new Fixed({ answers: [], then: at(200) });

export const fanOut: Scenario = {
  name: "fan-out",
  expects:
    "One delivery to each of the three destinations its source is connected to, each delivered on its first attempt.",
  perHour: 60,
  source: "fan-out",
  provider: "github",
  body: () => "json",
  receivers: [
    { name: "fan-out-a", answers: ok },
    { name: "fan-out-b", answers: ok },
    { name: "fan-out-c", answers: ok },
  ],
  replay: false,
  sampled: false,
};
