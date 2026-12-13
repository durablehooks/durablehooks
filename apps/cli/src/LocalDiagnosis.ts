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
 * explained by `FaultOutcome.note` instead. A failed result is explained
 * by its latest attempt that failed, so a failed repeat is not read from a
 * later copy that passed, while a replay that passed is the result.
 *
 * A next test is offered as a command only when the send was a plain
 * trigger of a named event, which a new trigger sends the same way. A body,
 * header or seed of its own may take another branch of the handler, and
 * history or a replay does not say which were given, so then the hint says
 * to add the test to the same trigger instead, without repeating a value.
 * A step of a scenario was never a trigger of its own: a pass offers no
 * next test, which would mean a trigger the scenario does not send, and a
 * failure that may already have acted says to run the scenario again.
 *
 * Every send runs the handler, and a handler that answered may already have
 * acted. So a replay is offered only for a failure, as the retry a provider
 * would make, never for a pass and never as the way to read why it failed:
 * a replay's answer is its own, and the handler's logs already say why the
 * first send failed. Nor is it offered once any attempt kept on the ID got
 * a 2xx, as a wrongly accepted fault or a failed repeat's later copy does:
 * the handler took that request, so the hint says it may already have
 * acted. `dh replay` still sends it when asked.
 *
 * A body that still has a masked fixture's placeholders proves less: a 2xx
 * shows only that the handler received it, and a failure may come from the
 * placeholders. Its `warning` says so, and a pass then offers no next test,
 * since the body has to be restored first. A faulted result tests the
 * signature, which placeholders do not change, so it is not warned. */
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Array as Arr, Option } from "effect";
import { address, selectCommand } from "./DevelopmentProject.ts";
import { passed } from "./FaultOutcome.ts";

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
  /** Sent as a named event with no body, header or seed of its own, so a
   * new `dh trigger <source> <event> --dev` sends the same input. Absent
   * when that is not known, as for history and replays. */
  readonly plain?: boolean;
  /** The command that runs the scenario this send was a step of. */
  readonly scenario?: string;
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

/** The next test after an unfaulted pass, and what it checks: a bad
 * signature for a signed source, a duplicate for an unsigned named event.
 * An unsigned custom body has no identity a handler could deduplicate on. */
const nextTest = (
  facts: Facts,
): { readonly flag: string; readonly checks: string } | undefined => {
  if (facts.preset !== null)
    return {
      // A token or basic credential covers no body, so only a missing or
      // wrong one shows that the handler checks it.
      flag:
        Presets.resolve(facts.preset).pattern === "hmac"
          ? "--fault tampered"
          : "--fault unsigned",
      checks: "the handler rejects a bad signature",
    };
  if (facts.event === "custom") return undefined;
  return { flag: "--repeat 2", checks: "the handler ignores a duplicate" };
};

/** After a pass, a new send that says what it tests, never the same one
 * again: the next test, or for a faulted pass the unfaulted control that
 * `FaultOutcome.note` asks for. Only a plain trigger is given as a command. */
const afterPass = (facts: Facts): Diagnosis => {
  if (facts.scenario !== undefined) return {};
  const trigger = "dh trigger " + facts.source + " " + facts.event + " --dev";
  const rebuilt = facts.plain === true && facts.event !== "custom";
  // FaultOutcome's note says how to run the control on any other input.
  if (facts.fault !== null) return rebuilt ? { next: trigger } : {};
  const test = nextTest(facts);
  if (test === undefined) return {};
  return rebuilt
    ? { next: trigger + " " + test.flag }
    : {
        hint:
          "Next, check that " +
          test.checks +
          ": run the same trigger again with the same input and " +
          test.flag +
          " added.",
      };
};

/** Why a failure is not replayed when an attempt on it got a 2xx, or
 * nothing. The attempt is named unless it is the one already explained. */
const acted = (
  facts: Facts,
  failing: Facts["attempts"][number],
): string | undefined =>
  Arr.findLastIndex(facts.attempts, (a) => passed(null, a.status)).pipe(
    Option.map((index) => {
      const attempt = facts.attempts[index];
      return (
        (attempt === failing
          ? "The handler"
          : "Attempt " +
            (index + 1) +
            " was accepted with " +
            attempt?.status +
            ", so the handler") +
        " may already have acted, and a replay would run it again. Once it is fixed, " +
        (facts.scenario === undefined
          ? "run the same trigger again."
          : "run the scenario again: " + facts.scenario + ".")
      );
    }),
    Option.getOrUndefined,
  );

/** The hint and next command after a failure. */
const afterFailure = (
  facts: Facts,
  failing: Facts["attempts"][number],
): Diagnosis => {
  const accepted = acted(facts, failing);
  const replay = accepted === undefined ? "dh replay " + facts.id : undefined;
  const join = (...hints: ReadonlyArray<string | undefined>) => {
    const hint = hints.filter((h) => h !== undefined).join(" ");
    return hint === "" ? {} : { hint };
  };
  const command = (next: string | undefined) =>
    next === undefined ? {} : { next };
  // The connection error already says what went wrong.
  if (failing.status === null)
    return {
      ...join(accepted),
      ...command(
        failing.error !== null && failing.error.startsWith("Connection failed")
          ? "dh dev"
          : replay,
      ),
    };
  // FaultOutcome's note explains a faulted result.
  if (facts.fault !== null) return { ...join(accepted), ...command(replay) };
  const found = hintFor(failing.status, facts);
  return {
    ...join(found.hint, accepted),
    ...command(found.next === "select" ? "dh dev" : replay),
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
          " Replace them with synthetic values, including type and action where applicable. Check that the expected handler ran. If investigating a failure, reproduce it before testing the fix.",
      };
    return afterPass(facts);
  }
  const failing = Arr.findLast(
    facts.attempts,
    (a) => !passed(facts.fault, a.status),
  ).pipe(Option.getOrElse(() => last));
  if (masked)
    return {
      ...afterFailure(facts, failing),
      warning:
        restore +
        " The failure may come from them rather than from the original request.",
    };
  return afterFailure(facts, failing);
};
