/** What `dh fixtures capture` says after saving a masked body: how the
 * original was checked, how to sign local sends the same way, what to
 * restore, and where the original error is.
 *
 * A cold user captured a Stripe request on a source named `billing`,
 * selected `dh dev billing` without `--as` and sent the masked body
 * unsigned. The handler ignored `type: "[redacted]"`, answered 200, and the
 * bug looked fixed. So a 2xx counts only once a local send has failed the
 * way the original did, and no hint ever offers turning a signature check
 * off, or a built-in sample event, as a way to get one: both pass on
 * another code path.
 *
 * Everything here comes from the request's stored verdict, which the
 * capture has already read, and the local target `dh dev` selected. Its
 * scheme is a preset's or a pattern's name, our own words, and is named only
 * when this dh knows it. A source's name never chooses a scheme. Nothing the
 * sender chose is repeated: not the body, a header, the event type or a
 * scheme name this dh does not know. Headers are never captured, so a
 * provider that names its event in one is told which header to add. */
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
const eventHeaders: Partial<Record<Presets.PresetName, string>> = {
  github: "x-github-event",
  gitlab: "x-gitlab-event",
  shopify: "x-shopify-topic",
};

const select = (facts: Facts, preset: string) =>
  selectCommand({ source: facts.source, to: facts.local?.to, preset });

const signing = (
  facts: Facts,
  checkedAs: Known | null,
): ReadonlyArray<string> => {
  const verdict = facts.verification;
  if (verdict === null)
    return [
      "Not checked when received, so dh cannot tell which signature your handler expects. Select the one it checks with " +
        select(facts, "<preset>") +
        ".",
    ];
  if (checkedAs === null)
    return [
      "Checked by a scheme this dh does not know. Update dh, or select the signing your handler checks with " +
        select(facts, "<preset>") +
        ".",
    ];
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

const restoring = (facts: Facts, checkedAs: Known | null): string => {
  const header = Schema.is(Presets.PresetName)(checkedAs)
    ? eventHeaders[checkedAs]
    : undefined;
  return (
    (facts.placeholders
      ? 'Replace each "[redacted]" with a synthetic value. '
      : "") +
    "Masked numbers read 0. " +
    (header !== undefined
      ? "Add the original event as a synthetic " +
        header +
        " header with -H, since a capture never keeps headers."
      : Schema.is(Presets.PresetName)(checkedAs)
        ? "Restore the original event type in the body."
        : "Restore the original event type your handler routes on, in the body or with -H.")
  );
};

export const make = (facts: Facts): Hint => {
  const verification = facts.verification?.status ?? null;
  const scheme = facts.verification?.scheme;
  const checkedAs = Schema.is(Known)(scheme) ? scheme : null;
  const timeline = "dh timeline " + facts.requestId + " --summary";
  return {
    verification,
    checkedAs,
    hints: [
      ...signing(facts, checkedAs),
      restoring(facts, checkedAs),
      "A 2xx counts only after a local send fails the way the original did, on the same code path.",
      "Check the original error first: " +
        (facts.target === undefined
          ? timeline + " on the API you captured from."
          : timeline + " " + facts.target),
      "Then: dh trigger " + facts.source + " " + facts.name + " --dev",
    ],
  };
};
