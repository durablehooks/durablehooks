/** What a local test expects of the handler and what its result shows.
 * Without a fault the handler should accept the request with a 2xx. With a
 * signature fault it should reject it with 400, 401 or 403, the statuses a
 * signature check answers with. A redirect, a missing route (404, 405), a
 * rate limit (429), a server error or no response shows that the check
 * was never reached, so none of them passes.
 *
 * A status does not show why the handler refused the request. The note
 * therefore asks for an unfaulted control first: the same input with only
 * the fault removed, since another body, header or seed can take another
 * branch of the handler. The CLI never sends one on its own, because it
 * would run the handler's side effects again. */
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Array as Arr, Option } from "effect";

/** The statuses a handler rejects a bad signature with. */
export const rejections: ReadonlyArray<number> = [400, 401, 403];

const accepted = (status: number) => status >= 200 && status < 300;

/** Whether one attempt's status is what the test asked the handler for. */
export const passed = (fault: Fault | null, status: number | null): boolean =>
  status !== null &&
  (fault === null ? accepted(status) : rejections.includes(status));

interface Outcome {
  readonly fault: Fault | null;
  readonly preset: Presets.PresetName | null;
  readonly attempts: ReadonlyArray<{ readonly status: number | null }>;
  readonly ok: boolean;
}

/** One sentence or two on what a faulted result proves, or nothing when
 * no fault was asked for. A failed result describes the latest attempt
 * that failed, so a failed repeat is not explained by its last copy. */
export const note = ({
  fault,
  preset,
  attempts,
  ok,
}: Outcome): string | undefined => {
  if (fault === null) return undefined;
  const failing = ok
    ? Option.none()
    : Arr.findLast(attempts, (a) => !passed(fault, a.status));
  const status = Option.orElse(failing, () => Arr.last(attempts)).pipe(
    Option.flatMapNullishOr((a) => a.status),
    Option.getOrNull,
  );
  if (status === null) return "No response, so the fault was not tested.";
  if (ok)
    return (
      `Rejected (${status}) as expected for a ${fault} signature. ` +
      "A status alone does not show which check rejected it. " +
      "Run the same trigger with the same body, headers and seed and " +
      "only --fault removed, and confirm a 2xx."
    );
  // Every attempt was a rejection, yet the result is not a pass: an
  // earlier dh saved it, which failed every faulted result, or a send to
  // it has started and not finished.
  if (Option.isNone(failing))
    return (
      `Rejected (${status}), but not saved as a pass, by an earlier dh ` +
      "or a send still running. Replay it to check again."
    );
  if (accepted(status)) {
    // A token or basic credential covers no body, so editing it changes
    // nothing the handler checks. Every other preset signs the body.
    const scheme = preset === null ? undefined : Presets.resolve(preset);
    if (fault === "tampered" && scheme && scheme.pattern !== "hmac")
      return (
        `Accepted (${status}). ${scheme.name}'s ${scheme.pattern} check ` +
        "does not cover the body, so tampering changes nothing it checks. " +
        "Use --fault unsigned or wrong-secret."
      );
    return (
      `Accepted (${status}) with a ${fault} signature. ` +
      "Verify the signature on the raw body and reject it with 400, 401 or 403."
    );
  }
  return (
    `Expected 400, 401 or 403 for a ${fault} signature, got ${status}. ` +
    "Check the handler address and that it verifies before other work."
  );
};
