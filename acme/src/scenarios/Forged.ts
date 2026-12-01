/**
 * Forged: a source the service verifies as Stripe's, in `enforce` mode,
 * sent a webhook whose body was changed after it was signed, as a forger
 * who altered an amount would send it.
 *
 * Ingest must store it, hold it and answer 401; nothing may arrive at the
 * receiver its source is connected to; and the API must have the request,
 * held, with no delivery. A forged webhook delivered is the worst thing
 * verifying could do, and the event's finding says so in as many words.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const forged: Scenario = {
  name: "forged",
  expects:
    "Its body changed after it was signed, it is held: ingest answers 401, nothing is delivered, and the API has it held.",
  perHour: 6,
  source: "forged",
  provider: "stripe",
  body: () => "json",
  receivers: [
    { name: "forged", answers: new Fixed({ answers: [], then: at(200) }) },
  ],
  replay: false,
  sampled: false,
  signed: "forged",
};
