/**
 * A request's verdict: whether its sender proved who it is, as its caller
 * checked it when the request arrived (docs/signatures.md).
 *
 * Like `source`, it is its caller's reading, kept and never worked out
 * here: this context does not know how a signature is checked, and does
 * not import the context that does. It keeps what it needs to act on, the
 * status and the mode, and the rest as its caller gave it: the reason's
 * tag, the scheme's name, and the whole check (the steps a person is
 * shown, and the verdict with its reason), as JSON it does not read.
 *
 * A request whose source does not verify has no verdict (`null` on the
 * request), and so has every request stored before verdicts were.
 *
 * **Held** is the one rule here: a verdict that failed under `enforce` is
 * held, so the request is given no delivery (`Requests.receive`). One that
 * failed under `report` is delivered as usual.
 */
import { Schema } from "effect";

/** `verified`: the sender proved it; `failed`: it did not, for a reason. */
export const VerificationStatus = Schema.Literals(["verified", "failed"]);
export type VerificationStatus = typeof VerificationStatus.Type;

/**
 * What the source does with a failed check: `enforce` holds the request,
 * `report` records the verdict and delivers it anyway.
 */
export const VerificationMode = Schema.Literals(["enforce", "report"]);
export type VerificationMode = typeof VerificationMode.Type;

/**
 * What a list of requests is narrowed to by verdict: `verified`, `failed`,
 * or `none`, the requests that were not checked.
 */
export const VerificationFilter = Schema.Literals([
  "verified",
  "failed",
  "none",
]);
export type VerificationFilter = typeof VerificationFilter.Type;

const Fields = Schema.Struct({
  status: VerificationStatus,
  mode: VerificationMode,
  /** Why it failed: the failure reason's tag. `null` when verified. */
  reason: Schema.NullOr(Schema.NonEmptyString),
  /** How the source verifies: a preset's name, or a pattern's. */
  scheme: Schema.NonEmptyString,
  /**
   * The check as its caller encoded it: every step taken, and the verdict.
   * JSON this context keeps and never reads; the API types it.
   */
  check: Schema.Unknown,
});

/** A failed verdict has its reason, and a verified one has none. */
const reasoned = Schema.makeFilter((verification: typeof Fields.Type) =>
  (verification.status === "failed") === (verification.reason !== null)
    ? true
    : {
        path: ["reason"],
        issue:
          verification.status === "failed"
            ? "a failed verdict has a reason"
            : "a verified verdict has no reason",
      },
);

export class Verification extends Schema.Class<Verification>(
  "@durablehooks/delivery/Verification",
)(Fields.check(reasoned)) {
  /** Failed under `enforce`: the request is given no delivery. */
  get held(): boolean {
    return isHeld(this);
  }
}

/** Whether a verdict holds its request back. `null` (not checked) never does. */
export const isHeld = (
  verification: {
    readonly status: VerificationStatus;
    readonly mode: VerificationMode;
  } | null,
): boolean =>
  verification !== null &&
  verification.status === "failed" &&
  verification.mode === "enforce";
