/**
 * What checking a held request again comes to (docs/signatures.md,
 * "Checking again"), decided from the verdict the check reached, read
 * with what its source says now:
 *
 * - `verified`: it passed, so it is given its deliveries;
 * - `released`: it is given them without passing, because its source no
 *   longer verifies (no verdict) or now only reports (failed under
 *   `report`): nothing holds it any more;
 * - `held`: it failed again under `enforce`, and stays held.
 *
 * A request that was not held is never checked again, so has none of
 * these: the use case answers it as it is (`CheckedAgain`'s `notHeld`).
 */
import { Schema } from "effect";
import { isHeld, type Verification } from "./Verification.ts";

export const CheckOutcome = Schema.Literals(["verified", "released", "held"]);
export type CheckOutcome = typeof CheckOutcome.Type;

/** What a verdict reached now does to a held request. */
export const outcomeOf = (
  verification: Pick<Verification, "status" | "mode"> | null,
): CheckOutcome =>
  isHeld(verification)
    ? "held"
    : verification?.status === "verified"
      ? "verified"
      : "released";
