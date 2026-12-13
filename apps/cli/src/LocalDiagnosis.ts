/** What a local result most likely means and the one command to run next,
 * for `dh trigger --dev`, `dh replay`, `dh inspect` and the `dh mcp --dev`
 * tools. People using a screen reader hear every line, so the result says
 * each thing once: a hint only where the status alone does not explain it,
 * and one next command that moves the test forward, never the command that
 * printed it.
 *
 * Everything here is worked out from what dh already keeps: the status,
 * the fault and the selected target. It never reads the handler's answer,
 * which only `--response` shows (`LocalAnswer.ts`). A faulted result is
 * explained by `FaultOutcome.note` instead.
 *
 * Every send runs the handler, and a handler that answered may already have
 * acted. So a replay is offered only for a failure, as the retry a provider
 * would make, never for a pass and never as the way to read why it failed:
 * a replay's answer is its own, and the handler's logs already say why the
 * first send failed.
 *
 * A body that still has a masked fixture's placeholders proves less: a 2xx
 * shows only that the handler received it, and a failure may come from the
 * placeholders. Its `warning` says so, and a pass then offers no next test,
 * since the body has to be restored first. A faulted result tests the
 * signature, which placeholders do not change, so it is not warned. */
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { address, selectCommand } from "./DevelopmentProject.ts";

export interface Facts {
  readonly id: string;
  readonly source: string;
  readonly event: string;
  readonly to: string;
  readonly preset: Presets.PresetName | null;
  readonly fault: Fault | null;
  readonly ok: boolean;
  /** The body still has `ProjectFixtures.placeholder` values. */
  readonly placeholders?: boolean;
  readonly attempts: ReadonlyArray<{
    readonly status: number | null;
    readonly error: string | null;
  }>;
}

export interface Diagnosis {
  readonly hint?: string;
  readonly warning?: string;
  readonly next?: string;
}

const restore =
  'The body still has "[redacted]" placeholders from a masked fixture.';

const isRedirect = (status: number) => status >= 300 && status < 400;

const hintFor = (
  status: number,
  facts: Facts,
): { readonly hint: string; readonly next: "replay" | "select" } => {
  const signed = facts.preset !== null;
  switch (status) {
    case 400:
      return {
        hint: signed
          ? "The handler refused it as a bad request. Check that it verifies the raw body before parsing it, with this source's key from dh dev."
          : "The handler refused it as a bad request. Check the body and content type it expects.",
        next: "replay",
      };
    case 401:
    case 403:
      return {
        hint: signed
          ? "Check the route’s authentication and this source’s development key from dh dev. Verify the raw body before parsing it."
          : "This source sends unsigned requests. Select the signing preset your handler expects with " +
            selectCommand({
              source: facts.source,
              to: facts.to,
              preset: "<preset>",
            }) +
            ".",
        next: "select",
      };
    case 404:
      return {
        hint:
          "Nothing handles POST at " +
          address(facts.to) +
          ". Check the route, then select its address with dh dev.",
        next: "select",
      };
    case 405:
      return {
        hint: "The route does not accept POST. Webhooks arrive as POST requests.",
        next: "replay",
      };
    case 408:
      return {
        hint: "The handler stopped waiting for the request body.",
        next: "replay",
      };
    case 413:
      return {
        hint: "The body exceeds the request size limit. Check the fixture size and the limits on this route.",
        next: "replay",
      };
    case 415:
      return {
        hint: "The handler does not accept this content type. Accept application/json on this route.",
        next: "replay",
      };
    case 422:
      return {
        hint: "The handler read the request but refused its contents. Check that it accepts this event's shape.",
        next: "replay",
      };
    case 429:
      return {
        hint: "Rate limit reached. Check the handler’s retry guidance before replaying.",
        next: "replay",
      };
    case 500:
      return {
        hint: "The handler returned 500. Check its logs for the error.",
        next: "replay",
      };
    case 502:
    case 504:
      return {
        hint: "A proxy or dev server in front of the handler could not get an answer from it. Check that the app behind it is running.",
        next: "replay",
      };
    case 503:
      return {
        hint: "The handler or a dependency may not be ready. Check the app and proxy logs.",
        next: "replay",
      };
    default:
      if (isRedirect(status))
        return {
          hint: "The handler redirected. dh does not follow redirects. Select the final address, often with or without a trailing slash.",
          next: "select",
        };
      return {
        hint:
          status >= 500
            ? "Check the app and proxy logs for the error."
            : status >= 400
              ? "The handler refused the request."
              : "The handler answered without a 2xx.",
        next: "replay",
      };
  }
};

/** The body `dh dev` suggests for a source without examples. */
const sample = `--data '{"hello":"world"}'`;

/** The next test after a pass, always a new send that says what it tests:
 * a bad signature for a signed source, a duplicate for an unsigned one, or
 * for a faulted pass the unfaulted control `FaultOutcome.note` asks for. A
 * custom body is not repeated in a command, where it would be shown and
 * kept in shell history. */
const afterPass = (facts: Facts): string | undefined => {
  const named = facts.event !== "custom";
  const trigger =
    "dh trigger " + facts.source + (named ? " " + facts.event : "") + " --dev";
  if (facts.fault !== null) return named ? trigger : undefined;
  if (facts.preset !== null) {
    // A token or basic credential covers no body, so only a missing or
    // wrong one shows that the handler checks it.
    const fault =
      Presets.resolve(facts.preset).pattern === "hmac"
        ? "tampered"
        : "unsigned";
    return (named ? trigger : trigger + " " + sample) + " --fault " + fault;
  }
  // An unsigned sample has no identity a handler could deduplicate on.
  return named ? trigger + " --repeat 2" : undefined;
};

/** The hint and next command after a failure. */
const afterFailure = (
  facts: Facts,
  last: Facts["attempts"][number],
): Diagnosis => {
  const replay = "dh replay " + facts.id;
  // The connection error already says what went wrong.
  if (last.status === null)
    return {
      next:
        last.error !== null && last.error.startsWith("Connection failed")
          ? "dh dev"
          : replay,
    };
  // FaultOutcome's note explains a faulted result.
  if (facts.fault !== null) return { next: replay };
  const found = hintFor(last.status, facts);
  return {
    hint: found.hint,
    next: found.next === "select" ? "dh dev" : replay,
  };
};

export const diagnose = (facts: Facts): Diagnosis => {
  const last = facts.attempts.at(-1);
  if (last === undefined) return {};
  const masked = facts.placeholders === true && facts.fault === null;
  if (facts.ok) {
    if (masked)
      return {
        warning:
          restore +
          " Replace them with synthetic values, including the event type. A 2xx counts only after a local send fails the way the original did.",
      };
    const next = afterPass(facts);
    return next === undefined ? {} : { next };
  }
  if (masked)
    return {
      ...afterFailure(facts, last),
      warning:
        restore +
        " The failure may come from them rather than from the original request.",
    };
  return afterFailure(facts, last);
};
