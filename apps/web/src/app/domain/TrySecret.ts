/**
 * Trying a secret against a request in the browser, before it is set
 * (docs/signatures.md, "The dashboard"): which scheme the trial runs, how
 * a secret as typed is refused before anything runs, and what the trial
 * came to, in a line.
 *
 * The trial runs the signatures context's own check, so it says exactly
 * what the service would: the scheme is the one routing gives the source
 * now, as checking the request again would use, and failing that the one
 * the request was checked as, where that is a preset. Its timestamp is
 * read against when the request arrived, never now.
 *
 * Pure, so every case is a row in a table. Nothing here holds a secret:
 * a typed one is read and let go, and a check names a key only by its
 * last four characters.
 */
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { SourceName } from "@durablehooks/routing/domain/Names";
import type { Check } from "@durablehooks/signatures/domain/Check";
import type * as Presets from "@durablehooks/signatures/domain/Presets";
import { Schema } from "effect";
import * as Verdict from "./Verdict.ts";

const isSourceName = Schema.is(SourceName);

/**
 * How routing in force verifies a source, read with the registry:
 * `undefined` while routing is unread, or when it says nothing of the
 * source, or nothing the registry reads.
 */
export const routingVerify = (
  routing: AppliedRouting | undefined,
  source: string | null,
): Presets.Verify | undefined =>
  routing !== undefined && source !== null && isSourceName(source)
    ? Verdict.verifyOf(routing.definition.verifyOf(source))
    : undefined;

/**
 * The scheme a secret is tried with, as a `verify`: routing's for the
 * source now; else the request's own scheme, if it is a preset; else
 * `null`, and nothing is offered to try.
 */
export const verifyFor = (input: {
  /** The routing in force, if it has been read. */
  readonly routing: AppliedRouting | undefined;
  readonly source: string | null;
  /** The scheme the request was checked as. */
  readonly scheme: string;
}): Presets.Verify | null => {
  const { routing, source, scheme } = input;
  const written = routingVerify(routing, source);
  if (written !== undefined) {
    return written;
  }
  return Verdict.presetOf(scheme) === undefined
    ? null
    : (scheme as Presets.PresetName);
};

/**
 * What a secret as typed is refused for before it is tried or set, if
 * anything: nothing typed, or a space at either end, which a provider
 * never puts there and a paste often does.
 */
export const typedProblem = (secret: string): string | null =>
  secret === ""
    ? "Paste the secret first."
    : secret.trim() !== secret
      ? "The secret starts or ends with a space. Paste it without, exactly as the provider shows it."
      : null;

/** What a trial came to, in one line. */
export const trialLine = (
  check: Check,
  scheme: string,
): { readonly passed: boolean; readonly text: string } => {
  const reason = Verdict.reasonOf(check);
  return reason === undefined
    ? { passed: true, text: "This secret verifies this request." }
    : { passed: false, text: Verdict.reasonText(reason, scheme) };
};

/** How the two buttons of the form are told apart in its entries. */
export const intentField = "intent";

export type Intent = "try" | "set";

/** Which button sent the form: setting only when it says so. */
export const intentOf = (value: string): Intent =>
  value === "set" ? "set" : "try";
