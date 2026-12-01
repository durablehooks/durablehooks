/**
 * Whether the scenarios whose sources the service verifies (`verified`,
 * `forged`) can be sent now: their sources verify in the routing in force,
 * each has the secret Acme signs with, and the destination's signing
 * secret can be read to check the service's signature.
 *
 * Acme and the service are deployed apart, so the service may not verify
 * sources yet: routing with `sources` refused or dropped, a secret's
 * endpoint answering 404. That is `Unavailable`, and Acme's own failure to
 * finish setting up (no answer, its fetches for the run spent) is
 * `Unready`. Either way a run does not send those scenarios, so nothing of
 * them is judged and nothing is wrong; the others it was asked for are sent
 * as ever. The run says why in its answer (`reasonOf`), and the report
 * beside each, until a run sends them (`noteOf`).
 */
export type Readiness =
  | { readonly _tag: "Ready" }
  /** The service does not verify sources yet: why, in a few words. */
  | { readonly _tag: "Unavailable"; readonly detail: string }
  /** Acme could not finish setting them up: why, in a few words. */
  | { readonly _tag: "Unready"; readonly detail: string };

export const ready: Readiness = { _tag: "Ready" };

export const unavailable = (detail: string): Readiness => ({
  _tag: "Unavailable",
  detail,
});

export const unready = (detail: string): Readiness => ({
  _tag: "Unready",
  detail,
});

const sentence = (detail: string) => detail.replace(/[.\s]+$/, "");

/**
 * Why those scenarios are not sent, whose failing it is first, as a clause
 * with no full stop; `null` when they can be sent.
 */
export const reasonOf = (readiness: Readiness): string | null => {
  switch (readiness._tag) {
    case "Ready":
      return null;
    case "Unavailable":
      return `not yet available on this service, which does not verify sources' signatures (${sentence(readiness.detail)})`;
    case "Unready":
      return `Acme could not set up its verifying sources, which is Acme's failing, not the service's (${sentence(readiness.detail)})`;
  }
};

/**
 * What the report says beside a scenario the last run that asked for it
 * did not send; `null` when it sent it.
 */
export const noteOf = (readiness: Readiness): string | null => {
  const reason = reasonOf(readiness);
  return reason === null ? null : `Not sent: ${reason}.`;
};
