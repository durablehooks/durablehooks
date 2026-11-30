/**
 * Intact: what a webhook platform must carry through untouched. The body
 * alternates between about 512 KB of JSON and bytes that are not text,
 * and must arrive byte for byte, with the provider's signature still
 * verifying, the sender's own headers kept and the hop's dropped. Every
 * scenario's arrivals are checked for this; this one makes the bodies hard.
 *
 * Few an hour: the service keeps every body, and has no retention yet.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const intact: Scenario = {
  name: "intact",
  expects:
    "Its large or binary body arrives byte for byte, with a signature that still verifies, the sender's headers, and none of the hop's.",
  perHour: 6,
  source: "intact",
  provider: "github",
  body: (index) => (index % 2 === 0 ? "large" : "binary"),
  receivers: [
    { name: "intact", answers: new Fixed({ answers: [], then: at(200) }) },
  ],
  replay: false,
  sampled: false,
};
