/** What `dh fixtures capture` says after saving a masked body: how the
 * original was checked, how to sign local sends the same way, what to
 * restore before a local 2xx means anything, and where the original error
 * is.
 *
 * A cold user captured a Stripe request on a source named `billing`,
 * selected `dh dev billing` without `--as` and sent the masked body
 * unsigned. The handler ignored `type: "[redacted]"`, answered 200, and the
 * bug looked fixed.
 *
 * Everything here comes from the request's stored verdict, which the
 * capture has already read, and the local target `dh dev` selected. Its
 * scheme is a preset's or a pattern's name, our own words, and is named only
 * when this dh knows it. A source's name never chooses a scheme. Nothing the
 * sender chose is repeated: not the body, a header, the event type or a
 * scheme name this dh does not know. Headers are never captured, so a
 * provider that names its event in one is told which header to add. */
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { PatternName } from "@durablehooks/signatures/domain/Patterns";
import { Schema } from "effect";
import { address, type Session } from "./DevelopmentProject.ts";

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
  readonly environmentId: string;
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

/** The command that selects this source signed as `preset`. */
const select = (facts: Facts, preset: Presets.PresetName | "<preset>") =>
  "dh dev " +
  facts.source +
  (preset === facts.source ? "" : " --as " + preset) +
  " --to " +
  (facts.local === undefined ? "<address>" : address(facts.local.to));

const signing = (
  facts: Facts,
  checkedAs: Known | null,
): ReadonlyArray<string> => {
  const verdict = facts.verification;
  if (verdict === null)
    return [
      "Not checked when received, so dh cannot tell which signature your handler expects. Choose one with " +
        select(facts, "<preset>") +
        ", or leave local sends unsigned.",
    ];
  if (checkedAs === null)
    return [
      "Checked by a scheme this dh does not know. Update dh, or choose local signing with " +
        select(facts, "<preset>") +
        ".",
    ];
  if (!Schema.is(Presets.PresetName)(checkedAs))
    return [
      "Checked by a custom " +
        checkedAs +
        " check when received. dh dev cannot sign that check.",
      "If your handler checks the Durablehooks destination signature, use " +
        select(facts, "standard-webhooks") +
        ". Otherwise local sends are unsigned, so skip your " +
        checkedAs +
        " check locally.",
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

const restoring = (checkedAs: Known | null): string => {
  const preset = Schema.is(Presets.PresetName)(checkedAs)
    ? checkedAs
    : undefined;
  const header = preset === undefined ? undefined : eventHeaders[preset];
  const example =
    preset === undefined ? undefined : Fixtures.forProvider(preset)[0]?.event;
  const event =
    header !== undefined
      ? " " +
        preset +
        " names the event in the " +
        header +
        " header, which a capture never keeps: add a synthetic one with -H."
      : preset !== undefined
        ? " Restore the event type in the body" +
          (example === undefined ? "" : ", such as " + example) +
          "."
        : " Restore any event type your handler routes on, in the body or with -H.";
  return (
    'Replace each "[redacted]" with a synthetic value and check numbers, which read 0.' +
    event +
    " Until then a 2xx shows only that the handler received it."
  );
};

export const make = (facts: Facts): Hint => {
  const verification = facts.verification?.status ?? null;
  const scheme = facts.verification?.scheme;
  const checkedAs = Schema.is(Known)(scheme) ? scheme : null;
  return {
    verification,
    checkedAs,
    hints: [
      ...signing(facts, checkedAs),
      ...(facts.placeholders ? [restoring(checkedAs)] : []),
      "Check the original error first: dh timeline " +
        facts.requestId +
        " --summary -e " +
        facts.environmentId,
      "Then: dh trigger " + facts.source + " " + facts.name + " --dev",
    ],
  };
};
