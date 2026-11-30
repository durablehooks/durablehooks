/**
 * Replay: delivered at once, then replayed by hand through the API, as a
 * customer would. One more attempt of the same delivery must arrive, with
 * the same delivery id and the next attempt number.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const replay: Scenario = {
  name: "replay",
  expects:
    "Delivered at once, then replayed through the API: one more attempt of the same delivery arrives, with the next attempt number.",
  perHour: 1,
  source: "replay",
  provider: "github",
  body: () => "json",
  receivers: [
    { name: "replay", answers: new Fixed({ answers: [], then: at(200) }) },
  ],
  replay: true,
  sampled: false,
};
