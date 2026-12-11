/**
 * The terms the meter Worker tells an environment with each settle
 * (docs/billing.md, "Where it is decided"): how many days to keep its
 * history (a held webhook the shorter of those and seven), and until when
 * to refuse a sender's webhooks, or the held ones. This is the shape on the object's call; the delivery
 * context keeps the same in its own words (`Limits`), and `limitsOf` is
 * the one place that maps one to the other, as `EnvironmentLive.ts` joins
 * the contexts.
 *
 * Every field `null` is the terms of no plan: refuse nothing, and keep
 * history as the deployment does (`DURABLEHOOKS_RETENTION_DAYS`), which is
 * what an environment never told anything does.
 */
import { Days, Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import { Schema } from "effect";

export class Terms extends Schema.Class<Terms>(
  "@durablehooks/environment/Terms",
)({
  /** A request is kept this many days; `null`, as the deployment says. */
  historyDays: Schema.NullOr(Days),
  /** Every sender's webhook is refused until then (429). */
  refuseUntil: Schema.NullOr(Schema.DateTimeUtc),
  /** A webhook that would be held is answered 401 and not kept until then. */
  refuseHeldUntil: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** Refuse nothing, keep as the deployment does. */
  static readonly none = new Terms({
    historyDays: null,
    refuseUntil: null,
    refuseHeldUntil: null,
  });
}

/** Terms as they cross to the object: JSON, the times as ISO text. */
export const TermsWire = Schema.toCodecJson(Terms);

/** The delivery context's limits for these terms. */
export const limitsOf = (terms: Terms): Limits =>
  new Limits({
    intake: new Intake({
      refuseUntil: terms.refuseUntil,
      refuseHeldUntil: terms.refuseHeldUntil,
    }),
    historyDays: terms.historyDays,
  });
