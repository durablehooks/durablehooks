/**
 * How long a rolled secret stays accepted beside the new one, and how many
 * secrets one name may have accepted at once.
 *
 * Rolling a secret replaces it, and keeps the old one accepted for a time,
 * so a sender (or, for a destination, a receiver) can change over without
 * a gap. Seven days at most, as Stripe allows when one of its secrets is
 * rolled: longer would leave a secret someone meant to retire working for
 * longer than any provider does.
 *
 * At most three are accepted at once for one name, the current one and two
 * previous. Verifying tries every accepted secret against every signature a
 * request carries, and signing adds a signature per secret to every
 * delivery, so the number is bounded; three lets a roll be rolled again
 * while the first overlap lasts (a mistake put right), and no more. A roll
 * that would make a fourth is refused (`TooManySecrets`): which of the old
 * ones to drop early is not ours to guess.
 */
import { Schema } from "effect";

/** The longest a previous secret is kept: seven days, in seconds. */
export const maxKeepSeconds = 7 * 24 * 60 * 60;

/** How long to keep the previous secret: none (0) to seven days. */
export const KeepPreviousSeconds = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: maxKeepSeconds }),
);
export type KeepPreviousSeconds = typeof KeepPreviousSeconds.Type;

/** The most secrets accepted at once for one name, the current included. */
export const maxInForce = 3;
