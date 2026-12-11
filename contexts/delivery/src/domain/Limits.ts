/**
 * What this context is told to hold an environment to, in its own terms:
 * how many days to keep its history, and whether to refuse a sender's
 * webhooks for now (`Intake`).
 *
 * The rules that decide them (a workspace's plan, its allowance, what it
 * used) are not here, and neither is the shape they are told in: whoever
 * hosts the environment works them out, tells it, and maps what it was
 * told to these (docs/billing.md, "Where it is decided"). This context
 * only keeps the last it was told and acts on it: `Requests.receive`
 * refuses, and retention (`RetentionPolicy`, `Pruning`) prunes.
 *
 * Nothing at all is the default: refuse nothing, and keep history as the
 * deployment says, which unset is for good. So an environment never told
 * anything, and one whose host has no plans, runs as it always has.
 */
import { DateTime, Duration, Option, Schema } from "effect";

/** A whole number of days, at least one. */
export const Days = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export type Days = typeof Days.Type;

/**
 * Whether a sender's webhooks are refused for now. Each is a moment until
 * which it holds, or `null`; a moment passed refuses nothing, so a refusal
 * ends by itself, without the environment being told again. A test event
 * is never refused by either: it is ours, and counted on nothing.
 */
export class Intake extends Schema.Class<Intake>(
  "@durablehooks/delivery/Intake",
)({
  /** Every webhook from a sender is refused until then. */
  refuseUntil: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * A webhook its verdict would hold is not kept until then: answered as
   * a held one is, and stored and counted nowhere.
   */
  refuseHeldUntil: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** Refuse nothing. */
  static readonly open = new Intake({
    refuseUntil: null,
    refuseHeldUntil: null,
  });

  /** Until when every sender's webhook is refused, at `now`, if it is. */
  refusedUntil(now: DateTime.Utc): DateTime.Utc | null {
    return this.refuseUntil !== null &&
      DateTime.isGreaterThan(this.refuseUntil, now)
      ? this.refuseUntil
      : null;
  }

  /** Whether a webhook that would be held is not kept, at `now`. */
  dropsHeld(now: DateTime.Utc): boolean {
    return (
      this.refuseHeldUntil !== null &&
      DateTime.isGreaterThan(this.refuseHeldUntil, now)
    );
  }
}

/** What the environment was last told. */
export class Limits extends Schema.Class<Limits>(
  "@durablehooks/delivery/Limits",
)({
  intake: Intake,
  /**
   * How many days a request is kept once received (a held one the shorter
   * of these and `Retention.heldAtMost`), or `null`: told nothing of it,
   * so the deployment's retention applies.
   */
  historyDays: Schema.NullOr(Days),
}) {
  /** Refuse nothing, keep as the deployment does: never told otherwise. */
  static readonly none = new Limits({
    intake: Intake.open,
    historyDays: null,
  });

  /**
   * How long history is kept under these, where the deployment keeps it
   * `deployment` (`DURABLEHOOKS_RETENTION_DAYS`, none when unset): the
   * days told win; told none, the deployment's; and with neither, for
   * good (docs/billing.md, "Retention").
   */
  keep(
    deployment: Option.Option<Duration.Duration>,
  ): Option.Option<Duration.Duration> {
    return this.historyDays === null
      ? deployment
      : Option.some(Duration.days(this.historyDays));
  }

  /** Whether these say the same as `that`, so nothing need be stored. */
  sameAs(that: Limits): boolean {
    const millis = (time: DateTime.Utc | null) =>
      time === null ? null : DateTime.toEpochMillis(time);
    return (
      millis(this.intake.refuseUntil) === millis(that.intake.refuseUntil) &&
      millis(this.intake.refuseHeldUntil) ===
        millis(that.intake.refuseHeldUntil) &&
      this.historyDays === that.historyDays
    );
  }
}
