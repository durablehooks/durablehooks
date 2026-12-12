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
 * explained by `FaultOutcome.note` instead. */
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import type { PresetName } from "@durablehooks/signatures/domain/Presets";
import { address } from "./DevelopmentProject.ts";

export interface Facts {
  readonly id: string;
  readonly source: string;
  readonly event: string;
  readonly to: string;
  readonly preset: PresetName | null;
  readonly fault: Fault | null;
  readonly ok: boolean;
  readonly attempts: ReadonlyArray<{
    readonly status: number | null;
    readonly error: string | null;
  }>;
}

export interface Diagnosis {
  readonly hint?: string;
  readonly next?: string;
}

/** Statuses whose answer usually says why, so a person investigating can
 * replay with `--response` to read it. Never suggested to an agent. */
const answerExplains: ReadonlyArray<number> = [400, 422, 500, 503];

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
          ? "The handler refused the signature. Give it this source's development key from the file dh dev shows, and verify the raw, unparsed body."
          : "The handler asked for credentials. This source sends unsigned requests. Select a signing preset with dh dev --as, or skip the check locally.",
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
        hint: "The body is larger than the handler accepts. Raise its body size limit for this route.",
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
        hint: "The handler rate limited it. Exempt the webhook route, or wait before replaying.",
        next: "replay",
      };
    case 500:
      return {
        hint: "The handler failed while processing it. Its own logs show the error.",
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
        hint: "The handler, or a dev server or proxy in front of it, is up but not ready. It may still be starting, or something it needs may be down. Check its logs.",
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
            ? "The handler failed. Its own logs show why."
            : status >= 400
              ? "The handler refused the request."
              : "The handler answered without a 2xx.",
        next: "replay",
      };
  }
};

/** The next test after a pass: a duplicate for an unsigned source, a bad
 * signature for a signed one, or for a faulted pass the unfaulted control
 * `FaultOutcome.note` asks for. */
const afterPass = (facts: Facts): string | undefined => {
  const named = facts.event !== "custom";
  const trigger = "dh trigger " + facts.source + " " + facts.event + " --dev";
  if (facts.fault !== null) return named ? trigger : undefined;
  if (facts.preset !== null && named) return trigger + " --fault tampered";
  return "dh replay " + facts.id;
};

export const diagnose = (facts: Facts): Diagnosis => {
  const last = facts.attempts.at(-1);
  if (last === undefined) return {};
  if (facts.ok) {
    const next = afterPass(facts);
    return next === undefined ? {} : { next };
  }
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

/** The next command as a person at a terminal reads it: where the answer
 * usually says why, the replay asks to show it. */
export const forTerminal = (
  next: string | undefined,
  facts: Pick<Facts, "id" | "fault" | "ok" | "attempts">,
): string | undefined => {
  const status = facts.attempts.at(-1)?.status;
  return next === "dh replay " + facts.id &&
    !facts.ok &&
    facts.fault === null &&
    status !== undefined &&
    status !== null &&
    answerExplains.includes(status)
    ? next + " --response"
    : next;
};
