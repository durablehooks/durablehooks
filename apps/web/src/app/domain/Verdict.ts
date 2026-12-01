/**
 * A request's verdict in the dashboard's words (docs/signatures.md, "The
 * dashboard"): the mark a list gives it, the verdict in a line, each step
 * of its check as a person reads it (a short name and a fragment of what
 * it found), why it failed and what to do about that, and why its mode
 * does what it does. The screens say state in labels and keep the why for
 * a tooltip, so the words here are fragments, not sentences.
 *
 * The reason itself is the signatures context's own sentence
 * (`FailureReason.sentence`), said with the preset's title, and the
 * preset's hint apart from it, so the card can put the hint, with what to
 * do, behind the reason's tooltip;
 * a request keeps its scheme's name, and the preset is found in the
 * registry by it, as `dh` finds it (`apps/cli/src/VerdictFormat.ts`). What
 * a step says follows `dh verify`'s lines (`apps/cli/src/Verify.ts`), and
 * what checking again did follows `dh requests verify`'s
 * (`apps/cli/src/CheckAgain.ts`), so the two say the same things.
 *
 * The scheme is shown as its provider (`shownOf`, `checkedAs`): the
 * preset's title beside its mark, and a line saying it is the built-in
 * preset and what it reads, so a Stripe source reads as Stripe's preset
 * and not as one more word. A scheme written out in routing says what
 * pattern it is instead.
 *
 * Pure, so every case is a row in a table. Nothing here is ever a
 * signature, nor a secret: of a key, only its last four characters.
 */
import type { Check, Step } from "@durablehooks/signatures/domain/Check";
import {
  duration,
  type FailureReason,
  sentence,
} from "@durablehooks/signatures/domain/FailureReason";
import type { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { titles } from "@durablehooks/signatures/domain/Patterns";
import type { Preset } from "@durablehooks/signatures/domain/Preset";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { DateTime, Option, Schema } from "effect";
import * as Format from "#lib/format";

/** What a verdict is told by: its status and its mode. */
export interface Verdict {
  readonly status: "verified" | "failed";
  readonly mode: "enforce" | "report";
}

/** A verdict with what it was checked as, and the check, as a request has it. */
export interface Checked extends Verdict {
  readonly scheme: string;
  readonly check: Check;
}

// The mark.

/**
 * What a request is marked with in a list: `verified`; `held` (failed
 * under `enforce`, so given no delivery); `delivered` (failed under
 * `report`, so delivered anyway). `null` for one not checked, which is
 * marked with nothing.
 */
export type Mark = "verified" | "held" | "delivered";

export const markOf = (verification: Verdict | null): Mark | null =>
  verification === null
    ? null
    : verification.status === "verified"
      ? "verified"
      : verification.mode === "enforce"
        ? "held"
        : "delivered";

/** The words of a mark, as short as a list's row allows. */
export const markLabels: Readonly<Record<Mark, string>> = {
  verified: "Verified",
  held: "Held",
  delivered: "Failed, delivered",
};

/** What a mark says to a pointer, and to a screen reader beside the word. */
export const markTitles: Readonly<Record<Mark, string>> = {
  verified: "Its signature matched",
  held: "Failed its check, so not delivered",
  delivered: "Failed its check in report mode, so delivered anyway",
};

/**
 * Why a mode does what it does, for the tooltip beside it: under
 * `enforce` a failure is held, under `report` it goes on, marked.
 */
export const modeTips: Readonly<Record<Verdict["mode"], string>> = {
  enforce: "A webhook that fails its check is held, not delivered",
  report:
    "A webhook that fails its check is delivered anyway, with x-durablehooks-verified: false",
};

// Who it is from.

const isPresetName = Schema.is(Presets.PresetName);

/** The preset a scheme's name is, if it is one. */
export const presetOf = (scheme: string): Preset | undefined =>
  isPresetName(scheme) ? Presets.presetOf(scheme) : undefined;

/**
 * How a scheme is named in a sentence: its provider's title (`Stripe`),
 * else what the pattern is (`an HMAC signature`), else its name.
 */
export const schemeTitle = (scheme: string): string =>
  presetOf(scheme)?.title ??
  (scheme in titles ? titles[scheme as keyof typeof titles] : scheme);

/**
 * A scheme as the card shows it, as a provider: the key its mark is kept
 * under (the preset's name, else the pattern's, which has no mark and is
 * drawn as its initial), what it is called, and in one line what kind of
 * check it is and what it reads.
 */
export interface SchemeShown {
  readonly name: string;
  readonly title: string;
  readonly caption: string;
}

/** A pattern's words without their article: "HMAC signature". */
const patternWords = (pattern: string): string | undefined => {
  const words =
    pattern in titles ? titles[pattern as keyof typeof titles] : undefined;
  if (words === undefined) {
    return undefined;
  }
  const bare = words.replace(/^(an?|the) /, "");
  return `${bare.slice(0, 1).toUpperCase()}${bare.slice(1)}`;
};

const decodeVerify = Schema.decodeUnknownOption(Presets.Verify);

/** A source's `verify` as routing keeps it, read with the registry, if it reads. */
export const verifyOf = (written: unknown): Presets.Verify | undefined =>
  written === undefined
    ? undefined
    : Option.getOrUndefined(decodeVerify(written));

/**
 * How a scheme is shown: a preset by its provider, a pattern written out
 * by what it is. The caption reads what the scheme itself says (the
 * headers it reads, the time it allows), never a provider's or a
 * pattern's case: "Preset · HMAC signature in stripe-signature · within 5
 * minutes".
 */
export const shownOf = (verify: Presets.Verify): SchemeShown =>
  shownWith(verify, Presets.resolve(verify).toleranceSeconds);

/** As `shownOf`, with the time allowed said as given, or not at all. */
const shownWith = (
  verify: Presets.Verify,
  toleranceSeconds: number | undefined,
): SchemeShown => {
  const scheme = Presets.resolve(verify);
  const preset = Option.getOrUndefined(scheme.preset);
  const what = patternWords(scheme.pattern) ?? scheme.pattern;
  const reads =
    scheme.reads.length === 0 ? "" : ` in ${scheme.reads.join(" and ")}`;
  return {
    name: scheme.name,
    title: preset?.title ?? what,
    caption: [
      preset === undefined ? "Configured in routing" : "Preset",
      `${what}${reads}`,
      toleranceSeconds === undefined
        ? undefined
        : `within ${duration(toleranceSeconds)}`,
    ]
      .filter((part) => part !== undefined)
      .join(" · "),
  };
};

/**
 * How a request's card shows the scheme it was checked as: a preset as
 * the registry has it, and a pattern written out, which the request names
 * only by its pattern, by that. The request names a preset only by its
 * name, though routing may have changed the time it allows, so the time
 * is the one its check read the timestamp with (`check`), and is not said
 * when the check has no such step.
 */
export const checkedAs = (scheme: string, check?: Check): SchemeShown =>
  isPresetName(scheme)
    ? shownWith(scheme, toleranceOf(check))
    : {
        name: scheme,
        title: patternWords(scheme) ?? scheme,
        caption: "Configured in routing",
      };

/** The time a check allowed a timestamp, if it read one. */
const toleranceOf = (check: Check | undefined): number | undefined => {
  for (const step of check?.steps ?? []) {
    if (step._tag === "TimestampWithin") return step.toleranceSeconds;
  }
  return undefined;
};

/** A secret by its last four, and whether it is the one before a roll. */
const secretWords = (label: KeyLabel): string =>
  [
    label.standing === "previous" ? "previous secret" : "secret",
    label.lastFour === "" ? undefined : `ending ${label.lastFour}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");

// The line.

/**
 * The verdict in a line, where it is said on its own (a test event's
 * result): `Verified as Stripe · secret ending 9f2c`, `Held · failed as
 * Stripe`.
 */
export const headline = (verification: Checked): string => {
  const title = schemeTitle(verification.scheme);
  const { verdict } = verification.check;
  if (verdict._tag === "Verified") {
    return `Verified as ${title} · ${secretWords(verdict.key)}`;
  }
  return verification.mode === "enforce"
    ? `Held · failed as ${title}`
    : `Failed as ${title} · delivered (report mode)`;
};

/**
 * The secret a verified check matched, as a fact: `ending 9f2c`, or
 * `ending 1a2b · previous` while a roll keeps the one before. Nothing for
 * a check that did not pass.
 */
export const matchedSecret = (check: Check): string | undefined => {
  const { verdict } = check;
  if (verdict._tag !== "Verified") {
    return undefined;
  }
  const { lastFour, standing } = verdict.key;
  const ending = lastFour === "" ? "matched" : `ending ${lastFour}`;
  return standing === "previous" ? `${ending} · previous` : ending;
};

/** Why a check failed, if it did. */
export const reasonOf = (check: Check): FailureReason | undefined =>
  check.verdict._tag === "Failed" ? check.verdict.reason : undefined;

/**
 * Why it failed, in the signatures context's own sentence, with the
 * provider's title and without its hint, which `hintOf` gives apart.
 */
export const reasonText = (reason: FailureReason, scheme: string): string => {
  const preset = presetOf(scheme);
  return sentence(
    reason,
    preset === undefined ? undefined : { title: preset.title },
  );
};

/** What the provider is known to do that causes this reason, if anything. */
export const hintOf = (
  reason: FailureReason,
  scheme: string,
): string | undefined => presetOf(scheme)?.hints[reason._tag];

/**
 * What to do about a reason: the one thing that puts it right, said for
 * the provider where its preset says where the secret is found. Short,
 * since it is read in a tooltip beside the reason, with **Check again**
 * beside it on the card. (`held` is kept for its callers: what to do is
 * the same either way.)
 */
export const remedy = (
  reason: FailureReason,
  scheme: string,
  _held = true,
): string => {
  const preset = presetOf(scheme);
  const title = schemeTitle(scheme);
  const where =
    preset === undefined
      ? "Copy it from the sender"
      : `Copy the ${preset.secret.label.toLowerCase()} from ${title}: ${preset.secret.foundAt}`;
  switch (reason._tag) {
    case "NoSecret":
      return `Set the source's secret. ${where}.`;
    case "NoMatch":
      return `Set the secret this sender signs with. ${where}.`;
    case "MissingHeader":
      return `Check that ${preset === undefined ? "the sender" : title} sends to this address and signs what it sends. No secret passes a request without the header.`;
    case "MalformedHeader":
      return `Check that the source's verify names the provider that sends to it. It does not sign as ${title} does.`;
    case "TimestampOutside":
      return reason.differenceSeconds >= 0
        ? "Have the provider send it again, or send a fresh one: a saved copy keeps its old time."
        : "Check the sender's clock: it is ahead of ours.";
  }
};

/**
 * Why a check failed beyond its reason, and what to do: the provider's
 * hint, if it has one, then the remedy, as one text for the reason's
 * tooltip. A hint names commands in backticks, which a tooltip shows as
 * they are typed.
 */
export const reasonTip = (reason: FailureReason, scheme: string): string =>
  [hintOf(reason, scheme)?.replaceAll("`", ""), remedy(reason, scheme)]
    .filter((part) => part !== undefined)
    .join(" ");

/**
 * Whether checking again could pass once the source's secret is right: a
 * request missing its header, or signed too long before it arrived, fails
 * again whatever the secret.
 */
export const secretCouldFix = (reason: FailureReason): boolean =>
  reason._tag === "NoSecret" || reason._tag === "NoMatch";

/**
 * A text cut where it names something in backticks (`stripe listen`), so
 * the screen can set those parts as code.
 */
export const pieces = (
  text: string,
): ReadonlyArray<{ readonly code: boolean; readonly text: string }> =>
  text
    .split("`")
    .map((part, index) => ({ code: index % 2 === 1, text: part }))
    .filter((part) => part.text !== "");

// The steps.

/** A step as a person reads it. */
export interface StepView {
  readonly passed: boolean;
  /** What was checked, in a few words. */
  readonly title: string;
  /**
   * What it found, as a fragment beside the title (`stripe-signature`),
   * or nothing where its facts say it.
   */
  readonly detail: string;
  /** Names and values, for a step that compares times. */
  readonly facts: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
  }>;
}

/** What a step that read one thing out of a header is called. */
const readTitles = {
  signature: "Signature read",
  timestamp: "Timestamp read",
  id: "Message id read",
  token: "Token read",
  credentials: "Credentials read",
} as const;

const readingWords = {
  signature: "signatures",
  timestamp: "timestamp",
  id: "message id",
  token: "token",
  credentials: "credentials",
} as const;

const comparedWords = {
  signature: "Signature",
  token: "Token",
  credentials: "Credentials",
} as const;

/**
 * An ISO time a check keeps, as a clock in UTC: the two times a check
 * compares are seconds apart, so the day would only crowd them.
 */
const clockOf = (iso: string): string =>
  Option.match(DateTime.make(iso), {
    onNone: () => iso,
    onSome: (time) => `${Format.clock(DateTime.toUtc(time))} UTC`,
  });

/** The secrets a signature was compared with, by their last four. */
const tried = (labels: ReadonlyArray<KeyLabel>): string => {
  const [first, ...rest] = labels;
  if (first === undefined) {
    return "No secret tried";
  }
  const endings = rest
    .filter((label) => label.lastFour !== "")
    .map((label) => label.lastFour);
  const ending = endings.length === 0 ? "" : ` ending ${endings.join(" and ")}`;
  const others =
    rest.length === 0
      ? ""
      : rest.length === 1
        ? `, previous${ending}`
        : `, ${rest.length} previous${ending}`;
  return `Tried ${secretWords(first)}${others}`;
};

export const stepView = (step: Step): StepView => {
  switch (step._tag) {
    case "HeaderFound":
      return step.passed
        ? {
            passed: true,
            title: "Header found",
            detail: step.header,
            facts: [],
          }
        : {
            passed: false,
            title: "Header missing",
            detail: step.header,
            facts: [],
          };
    case "HeaderRead": {
      if (!step.passed) {
        return {
          passed: false,
          title: "Header unreadable",
          detail: `No ${readingWords[step.reading]} read in ${step.header}`,
          facts: [],
        };
      }
      const what =
        step.reading === "signature" && step.count !== undefined
          ? step.count === 1
            ? "1 signature"
            : `${step.count} signatures`
          : readingWords[step.reading];
      return {
        passed: true,
        title: readTitles[step.reading],
        detail: `${what} in ${step.header}`,
        facts: [],
      };
    }
    case "TimestampWithin": {
      return {
        passed: step.passed,
        title: step.passed
          ? "Timestamp within tolerance"
          : "Timestamp outside tolerance",
        // Its facts say the times, how far apart and what is allowed
        // either way: a line beside the title would say them again.
        detail: "",
        facts: [
          { label: "Signed", value: clockOf(step.signedAt) },
          { label: "Arrived", value: clockOf(step.arrivedAt) },
          {
            label:
              step.differenceSeconds === 0
                ? "Difference"
                : step.differenceSeconds > 0
                  ? "Signed before"
                  : "Signed after",
            value:
              step.differenceSeconds === 0
                ? "none"
                : duration(step.differenceSeconds),
          },
          { label: "Allowed", value: duration(step.toleranceSeconds) },
        ],
      };
    }
    case "SignatureMatched":
      return step.matched === null
        ? {
            passed: false,
            title: `No ${step.compared} matched`,
            detail: tried(step.tried),
            facts: [],
          }
        : {
            passed: true,
            title: `${comparedWords[step.compared]} matched`,
            detail: secretWords(step.matched),
            facts: [],
          };
  }
};

/**
 * Every step of a check, as the card lists them. A source with no secret
 * takes no step, so its one line says that the secret is missing.
 */
export const stepsOf = (check: Check): ReadonlyArray<StepView> =>
  check.steps.length === 0 && reasonOf(check)?._tag === "NoSecret"
    ? [
        {
          passed: false,
          title: "No secret",
          detail: "Nothing checked",
          facts: [],
        },
      ]
    : check.steps.map(stepView);

// Where its deliveries would be.

/**
 * What the place of a request's deliveries says, when its verdict failed:
 * the state in a line, and why, for a tooltip.
 */
export const deliveriesNote = (
  verification: Verdict | null,
): { readonly title: string; readonly text: string } | null => {
  switch (markOf(verification)) {
    case "held":
      return {
        title: "Held · not delivered",
        text: "Delivered once it passes a check, where routing sends its source then",
      };
    case "delivered":
      return {
        title: "Failed · delivered (report mode)",
        text: modeTips.report,
      };
    default:
      return null;
  }
};
