/** Capture keeps a masked body, never the sender's header values. Suggest
 * local examples from known schemes and the selected target. Verification
 * alone says nothing about whether a destination failed or even ran. */
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { PatternName } from "@durablehooks/signatures/domain/Patterns";
import { Schema } from "effect";
import { selectCommand, type Session } from "./DevelopmentProject.ts";

const patternNames = [
  "hmac",
  "token",
  "basic",
] as const satisfies ReadonlyArray<PatternName>;
/** A scheme as this dh knows it: a preset or a written-out pattern. */
export const Known = Schema.Literals([...Presets.presetNames, ...patternNames]);
export type Known = typeof Known.Type;
export const Status = Schema.Literals(["verified", "failed"]);

export interface Facts {
  readonly source: string;
  readonly name: string;
  readonly requestId: string;
  /** The capture's API flags (`NextCommand.forEnvironment`), `undefined`
   * when its address cannot be shown. */
  readonly target: string | undefined;
  /** The stored verdict, `null` when the request was not checked. */
  readonly verification: {
    readonly status: "verified" | "failed";
    readonly scheme: string;
  } | null;
  /** The local target selected for this source, if any. */
  readonly local: Pick<Session, "to" | "preset"> | undefined;
  readonly placeholders: boolean;
}

export interface Hint {
  readonly verification: "verified" | "failed" | null;
  readonly checkedAs: Known | null;
  readonly hints: ReadonlyArray<string>;
}

// Each provider's documented header for its event (`EventType.headerNames`).
const examples: Partial<Record<Presets.PresetName, readonly [string, string]>> =
  {
    github: ["x-github-event", "workflow_run"],
    gitlab: ["x-gitlab-event", "Push Hook"],
    shopify: ["x-shopify-topic", "orders/create"],
  };

const select = (facts: Facts, preset: string | null) =>
  selectCommand({
    source: facts.source,
    to: facts.local?.to ?? "http://localhost:8080/hook",
    preset,
  });

const signing = (
  facts: Facts,
  checkedAs: Known | null,
): ReadonlyArray<string> => {
  const verdict = facts.verification;
  if (verdict === null || checkedAs === null) {
    const status =
      verdict === null
        ? "Not checked when received."
        : "Checked by a scheme this dh does not know.";
    const setup =
      facts.local !== undefined
        ? "Check the selected local target and signing with dh dev."
        : Schema.is(Presets.PresetName)(facts.source)
          ? "This source name defaults to provider signing. Check your handler before selecting it with " +
            select(facts, null)
          : "For a handler that expects no signature, use " +
            select(facts, null);
    return [
      status + " " + setup,
      "If your handler verifies a signature, choose the matching signing preset with --as when selecting the handler.",
    ];
  }
  if (!Schema.is(Presets.PresetName)(checkedAs))
    return [
      "Checked by a custom " +
        checkedAs +
        " check when received, which dh dev cannot sign. Sign local sends with the sender's own signing helper and a synthetic secret, and keep verification enabled.",
      "If your handler checks the Durablehooks destination signature instead, use " +
        select(facts, "standard-webhooks") +
        ".",
    ];
  const said =
    verdict.status === "verified"
      ? "Verified as " + checkedAs + " when received."
      : "Failed its " + checkedAs + " check when received.";
  return [
    said +
      (facts.local?.preset === checkedAs
        ? " Local sends for " +
          facts.source +
          " are signed as " +
          checkedAs +
          "."
        : " Sign local sends the same way: " + select(facts, checkedAs)),
    ...(checkedAs === "standard-webhooks"
      ? []
      : [
          "If your handler checks the Durablehooks destination signature instead, use --as standard-webhooks.",
        ]),
  ];
};

export const make = (facts: Facts): Hint => {
  const verification = facts.verification?.status ?? null;
  const scheme = facts.verification?.scheme;
  const checkedAs = Schema.is(Known)(scheme) ? scheme : null;
  const provider =
    Schema.is(Presets.PresetName)(checkedAs) &&
    checkedAs !== "standard-webhooks"
      ? checkedAs
      : facts.local?.preset && facts.local.preset !== "standard-webhooks"
        ? facts.local.preset
        : facts.source;
  const example = Schema.is(Presets.PresetName)(provider)
    ? examples[provider]
    : undefined;
  const timeline = "dh timeline " + facts.requestId + " --summary";
  return {
    verification,
    checkedAs,
    hints: [
      ...signing(facts, checkedAs),
      ...(facts.local === undefined
        ? [
            "Use your handler's loopback address in place of localhost:8080/hook.",
          ]
        : []),
      "Review the file before sending or sharing. Check keys and booleans for private data. " +
        (facts.placeholders
          ? 'Replace each "[redacted]" with a synthetic value. '
          : "") +
        "Masked numbers read 0. Set synthetic values for fields your handler reads, including type and action where applicable.",
      "Review the original request: " +
        (facts.target === undefined
          ? timeline + " on the API you captured from."
          : timeline + " " + facts.target),
      "Check the expected handler behavior. If investigating a failure, reproduce it locally before testing the fix.",
      ...(example
        ? [
            "Headers were not saved. Replace the example " +
              example[0] +
              " with the event your handler expects.",
          ]
        : [
            "Headers were not saved. Add any required synthetic event header with -H.",
          ]),
      "Then: dh trigger " +
        facts.source +
        " " +
        facts.name +
        " --dev" +
        (example ? " -H '" + example[0] + ": " + example[1] + "'" : ""),
    ],
  };
};
