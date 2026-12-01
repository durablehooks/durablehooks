/**
 * Checking held requests again, in the dashboard's words
 * (docs/signatures.md, "Checking again"): what one check did, in the
 * endpoint's own four outcomes, and, for **Check N again**, when to ask
 * for the next batch and what every batch together did.
 *
 * The words follow `dh requests verify`'s (`apps/cli/src/CheckAgain.ts`):
 * verified and delivered (or sent nowhere, where no connection sends its
 * source); released, and why; still held, and why (or, where the page
 * already gives that reason, only that it failed the same way); not held,
 * so nothing done. And for many: "Checked 50 again: 50 verified and
 * delivered.", with the reason most of those still held failed for.
 *
 * The bulk endpoint answers a hundred at a time, newest first, with `next`
 * to go on from. The screen asks one batch at a time, and stops when the
 * API says none is left, or when a batch moved nowhere (no request, or a
 * `next` that is where it began), so a loop can never run on.
 */
import type { RequestCheck } from "@durablehooks/api/CheckAgain";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Schema } from "effect";
import * as Verdict from "./Verdict.ts";

/** What a screen shows of something done: how it went, and in words. */
export interface Said {
  readonly tone: "success" | "warning" | "destructive" | "default";
  readonly title: string;
  readonly text: string | null;
}

/**
 * Whether two verdicts failed for one reason, said in the same words:
 * compared as the page says them, since that sentence is what would be
 * said twice.
 */
const sameReason = (
  checked: Verdict.Checked,
  shown: Verdict.Checked | null,
): boolean => {
  const reason = Verdict.reasonOf(checked.check);
  const before = shown === null ? undefined : Verdict.reasonOf(shown.check);
  return (
    reason !== undefined &&
    before !== undefined &&
    shown !== null &&
    Verdict.reasonText(reason, checked.scheme) ===
      Verdict.reasonText(before, shown.scheme)
  );
};

const deliveriesWord = (count: number) =>
  count === 1 ? "1 delivery" : `${count} deliveries`;

/**
 * What one check did, as the request's page says it. `shown` is the
 * verdict the page shows the request with now: a request still held for
 * the reason its card already gives is said to have failed the same way,
 * and the reason is not said twice; held for another, the new one is said.
 */
export const one = (
  check: RequestCheck,
  shown: Verdict.Checked | null = null,
): Said => {
  const verification = check.verification;
  const source = check.source ?? "its source";
  const given =
    check.deliveries.length === 0
      ? `No connection sends ${source} anywhere, so it is stored and sent nowhere.`
      : `It was given ${deliveriesWord(check.deliveries.length)}.`;
  switch (check.outcome) {
    case "verified":
      return {
        tone: "success",
        title:
          check.deliveries.length === 0
            ? "Verified"
            : "Verified, and delivered",
        text: `Checked again with the secrets in force now, it passed as ${Verdict.schemeTitle(verification?.scheme ?? "")}. ${given}`,
      };
    case "released":
      return {
        tone: "success",
        title:
          check.deliveries.length === 0
            ? "Released"
            : "Released, and delivered",
        text:
          verification === null
            ? `Its source no longer verifies, so nothing holds it: it was delivered with no verdict. ${given}`
            : `It failed as ${Verdict.schemeTitle(verification.scheme)} again, and was delivered anyway: its source now reports, and does not enforce. ${given}`,
      };
    case "held": {
      const reason =
        verification === null
          ? undefined
          : Verdict.reasonOf(verification.check);
      return {
        tone: "destructive",
        title: "Still held",
        text:
          reason === undefined || verification === null
            ? "It failed again, and is not delivered."
            : sameReason(verification, shown)
              ? "It failed the same way again, and is not delivered."
              : `${Verdict.reasonText(reason, verification.scheme)} ${
                  Verdict.secretCouldFix(reason)
                    ? "Set the source's secret, then check it again."
                    : Verdict.remedy(reason, verification.scheme)
                }`,
      };
    }
    case "notHeld":
      return {
        tone: "default",
        title: "Not held, so nothing was done",
        text:
          verification === null
            ? "Its source did not verify it."
            : verification.status === "verified"
              ? "It is verified."
              : "It failed verification under report, and was delivered anyway.",
      };
  }
};

/** What every batch of a bulk check did, so far. */
export const Tally = Schema.Struct({
  checked: Schema.Int,
  verified: Schema.Int,
  released: Schema.Int,
  /** Of those verified or released, the ones no connection sent anywhere. */
  verifiedNowhere: Schema.Int,
  releasedNowhere: Schema.Int,
  held: Schema.Int,
  notHeld: Schema.Int,
  /** Of those still held, why, by the sentence, and how many each. */
  reasons: Schema.Array(
    Schema.Struct({ reason: Schema.String, count: Schema.Int }),
  ),
});
export type Tally = typeof Tally.Type;

export const empty: Tally = {
  checked: 0,
  verified: 0,
  released: 0,
  verifiedNowhere: 0,
  releasedNowhere: 0,
  held: 0,
  notHeld: 0,
  reasons: [],
};

/** Why a check left its request held, as one sentence, if it says. */
const heldReason = (check: RequestCheck): string | undefined => {
  if (check.outcome !== "held" || check.verification === null) {
    return undefined;
  }
  const reason = Verdict.reasonOf(check.verification.check);
  return reason === undefined
    ? undefined
    : Verdict.reasonText(reason, check.verification.scheme);
};

/** The tally with one more batch in it. */
export const add = (
  tally: Tally,
  checks: ReadonlyArray<RequestCheck>,
): Tally => {
  const count = (outcome: RequestCheck["outcome"]) =>
    checks.filter((check) => check.outcome === outcome).length;
  const nowhere = (outcome: RequestCheck["outcome"]) =>
    checks.filter(
      (check) => check.outcome === outcome && check.deliveries.length === 0,
    ).length;
  const reasons = new Map(
    tally.reasons.map((each) => [each.reason, each.count]),
  );
  for (const check of checks) {
    const reason = heldReason(check);
    if (reason !== undefined) {
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  return {
    checked: tally.checked + checks.length,
    verified: tally.verified + count("verified"),
    released: tally.released + count("released"),
    verifiedNowhere: tally.verifiedNowhere + nowhere("verified"),
    releasedNowhere: tally.releasedNowhere + nowhere("released"),
    held: tally.held + count("held"),
    notHeld: tally.notHeld + count("notHeld"),
    reasons: [...reasons]
      .map(([reason, counted]) => ({ reason, count: counted }))
      .sort((a, b) => b.count - a.count),
  };
};

/**
 * Where the next batch begins, or `null` to stop: the API said none is
 * left, or this batch moved nowhere.
 */
export const nextFrom = (
  before: RequestId | undefined,
  batch: {
    readonly checked: ReadonlyArray<unknown>;
    readonly next: RequestId | null;
  },
): RequestId | null =>
  batch.next === null || batch.checked.length === 0 || batch.next === before
    ? null
    : batch.next;

/** What every batch together did, as the source's page says it. */
export const summary = (tally: Tally, source: string): Said => {
  if (tally.checked === 0) {
    return {
      tone: "default",
      title: `No request from ${source} is held`,
      text: "There was nothing to check again.",
    };
  }
  // Delivered only where a connection gave it a delivery.
  const parts = [
    [tally.verified - tally.verifiedNowhere, "verified and delivered"],
    [tally.verifiedNowhere, "verified and sent nowhere"],
    [tally.released - tally.releasedNowhere, "released and delivered"],
    [tally.releasedNowhere, "released and sent nowhere"],
    [tally.held, "still held"],
    [tally.notHeld, "no longer held"],
  ] as const;
  const said = parts
    .filter(([counted]) => counted > 0)
    .map(([counted, words]) => `${counted} ${words}`)
    .join(", ");
  const [commonest] = tally.reasons;
  return {
    tone: tally.held > 0 ? "warning" : "success",
    title: `Checked ${tally.checked} again: ${said}.`,
    text:
      commonest === undefined
        ? null
        : tally.held === commonest.count
          ? `Still held: ${commonest.reason}`
          : `Most still held: ${commonest.reason}`,
  };
};
