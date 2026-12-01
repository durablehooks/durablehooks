/**
 * A source's verification as the control plane says it: how it verifies,
 * whether it has the secret it needs, and how many of its webhooks are
 * held now. Pure, so the environment's screen and its tests say these the
 * same way.
 *
 * An operator is told whether a secret is set, never which one: the admin
 * API answers no more (`OperatorSource`). A source that verifies with no
 * secret fails every webhook it is sent, which under `enforce` holds all
 * of them: that is the state worth a mark.
 */
import type { OperatorSource } from "@durablehooks/api/AdminApi";
import * as Format from "#lib/format";

/** "Stripe", "hmac", or `null` when the source does not verify. */
export const schemeOf = (source: OperatorSource): string | null =>
  source.verify === null ? null : (source.verify.title ?? source.verify.scheme);

/** How a source's secret stands, for its mark. */
export type SecretState =
  /** It verifies, and has a secret. */
  | "set"
  /** It verifies under `enforce` with none: every webhook from it is held. */
  | "missing-held"
  /** It verifies under `report` with none: every one fails, and is delivered. */
  | "missing-delivered"
  /** It does not verify: a secret would not be used. */
  | "unused";

export const secretState = (source: OperatorSource): SecretState =>
  source.verify === null
    ? "unused"
    : source.secretSet
      ? "set"
      : source.verify.mode === "enforce"
        ? "missing-held"
        : "missing-delivered";

/** The words beside a secret's mark, and what they mean, for a pointer. */
export const secretWords: Readonly<
  Record<SecretState, { readonly label: string; readonly title: string }>
> = {
  set: {
    label: "Secret set",
    title: "The source has a secret to check its webhooks with.",
  },
  "missing-held": {
    label: "No secret: all held",
    title:
      "It verifies and has no secret, so every webhook from it fails verification and is held.",
  },
  "missing-delivered": {
    label: "No secret",
    title:
      "It verifies in report mode and has no secret, so every webhook from it fails verification, and is delivered anyway.",
  },
  unused: {
    label: "Not verified",
    title: "Its webhooks are not checked.",
  },
};

/** How many are held now: "37", or "100+" past what is counted. */
export const heldNowText = (heldNow: OperatorSource["heldNow"]): string =>
  heldNow.more
    ? `${Format.count(heldNow.count)}+`
    : Format.count(heldNow.count);

/**
 * The sources that verify with no secret under `enforce`: every webhook
 * from them is held, which the section says above its table.
 */
export const holdingEverything = (
  sources: ReadonlyArray<OperatorSource>,
): ReadonlyArray<OperatorSource> =>
  sources.filter((source) => secretState(source) === "missing-held");
