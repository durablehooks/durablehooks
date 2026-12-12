/**
 * The terms the meter Worker tells an environment with each settle
 * (docs/billing.md, "Where it is decided"): how many days to keep its
 * history (a held webhook the shorter of those and seven), and until when
 * to refuse a sender's webhooks, or the held ones. This is the shape on the object's call; the delivery
 * context keeps the same in its own words (`Limits`), and `limitsOf` is
 * the one place that maps one to the other, as `EnvironmentCore.ts` joins
 * the contexts.
 *
 * Every field `null` is the terms of no plan: refuse nothing, and keep
 * history as the deployment does (`DURABLEHOOKS_RETENTION_DAYS`), which is
 * what an environment never told anything does.
 *
 * `decidedAt` is when the meter read what the workspace used: two
 * batches' settles may arrive out of that order, and the object keeps the
 * terms decided last (`Limiting.tell`).
 */
import { Days, Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import { type DateTime, Schema } from "effect";

export class Terms extends Schema.Class<Terms>(
  "@durablehooks/environment/Terms",
)({
  /** A request is kept this many days; `null`, as the deployment says. */
  historyDays: Schema.NullOr(Days),
  /** Every sender's webhook is refused until then (429). */
  refuseUntil: Schema.NullOr(Schema.DateTimeUtc),
  /** A webhook that would be held is answered 401 and not kept until then. */
  refuseHeldUntil: Schema.NullOr(Schema.DateTimeUtc),
  /** When what they rest on was read: the newest decided wins. */
  decidedAt: Schema.DateTimeUtc,
  revision: Schema.optionalKey(Schema.Int),
  periodStart: Schema.optionalKey(Schema.Int),
}) {
  /** Refuse nothing, keep as the deployment does, decided at `decidedAt`. */
  static none(decidedAt: DateTime.Utc): Terms {
    return new Terms({
      historyDays: null,
      refuseUntil: null,
      refuseHeldUntil: null,
      decidedAt,
    });
  }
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
