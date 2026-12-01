/**
 * Whether the scenarios whose sources the service verifies (`verified`,
 * `forged`) can be sent now: their sources verify in the routing in force,
 * each has the secret Acme signs with, and the destination's signing
 * secret can be read to check the service's signature.
 *
 * Acme and the service are deployed apart, so the service may not verify
 * sources yet: routing with `sources` refused or dropped, a secret's
 * endpoint answering 404. That is `Unavailable`, and Acme's own failure to
 * finish setting up (no answer, its fetches for the minute spent) is
 * `Unready`. Either way those scenarios are not sent, so nothing of them is
 * judged and nothing is wrong; the others are sent as ever, and the report
 * says why beside each (`noteOf`).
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
 * What the report says beside a scenario that is not being sent, whose
 * failing it is first; `null` when it is being sent.
 */
export const noteOf = (readiness: Readiness): string | null => {
  switch (readiness._tag) {
    case "Ready":
      return null;
    case "Unavailable":
      return `Not sent: not yet available on this service, which does not verify sources' signatures (${sentence(readiness.detail)}).`;
    case "Unready":
      return `Not sent: Acme could not set up its verifying sources, which is Acme's failing, not the service's (${sentence(readiness.detail)}).`;
  }
};
