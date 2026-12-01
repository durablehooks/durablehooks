/**
 * Verified: a source the service verifies as Stripe's, in `enforce` mode,
 * with a secret Acme sets; Acme sends it a webhook signed as Stripe signs.
 * The destination refuses the first attempt, so it is retried.
 *
 * Every attempt must carry a Stripe signature made when that attempt was
 * sent, which Stripe's own check accepts with the source's secret, and the
 * service's signature, which verifies with the destination's signing
 * secret, under the same `webhook-id` each time; and say it was verified.
 * The retry is the point: a provider's signature forwarded as it was sent
 * is too old for the provider's check by the time a late retry arrives,
 * and that is the reason sources are verified at all.
 */
import { at, Fixed } from "../domain/Answer.ts";
import type { Scenario } from "../domain/Scenario.ts";

export const verified: Scenario = {
  name: "verified",
  expects:
    "Signed as Stripe signs, it is verified; answered 500 once, it is retried, and each attempt carries a Stripe signature made when it was sent and the service's own, both verifying.",
  perHour: 12,
  source: "verified",
  provider: "stripe",
  body: () => "json",
  receivers: [
    {
      name: "verified",
      answers: new Fixed({ answers: [at(500)], then: at(200) }),
    },
  ],
  replay: false,
  sampled: false,
  signed: "verified",
};
