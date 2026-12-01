/**
 * How a request's verdict (docs/signatures.md) is told in a terminal:
 * the word a list or `dh tail` marks it with, the reason a failed one
 * failed for as a sentence with its preset's hint, the check step by step
 * for `dh requests get`, and what `dh send` says of a webhook ingest held
 * or delivered after a failed check. Kept apart from the commands so the
 * text is tested without running one.
 *
 * A request keeps its scheme's name and its check, never the scheme: the
 * preset, for its title and hints, is found in the registry by that name
 * (`describedAs`), and a pattern written out has none. The steps are
 * printed as `dh verify` prints them (`Verify.ts`), so a check reads the
 * same wherever it is shown.
 *
 * A request not checked has no verdict, and every line here is then
 * exactly what it was before verdicts.
 *
 * Wherever a held request is told of, the way out is named once: once its
 * source's secret is right, `dh requests verify` checks it again
 * (`checkAgainHint`).
 */
import type { Verification } from "@durablehooks/delivery/domain/Verification";
import { Check } from "@durablehooks/signatures/domain/Check";
import {
  type FailureReason,
  sentence,
} from "@durablehooks/signatures/domain/FailureReason";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Option, Schema } from "effect";
import * as Verify from "./Verify.ts";

const isPresetName = Schema.is(Presets.PresetName);
const decodeCheck = Schema.decodeUnknownOption(Schema.toCodecJson(Check));

/** The preset a scheme's name is, if it is one. */
const presetNamed = (name: string) =>
  isPresetName(name) ? Presets.presetOf(name) : undefined;

/** A scheme, by the name a verdict keeps, as a check is told with it. */
export const describedAs = (name: string): Verify.Described => ({
  name,
  sentence: (reason) => sentence(reason, presetNamed(name)),
});

/** What a verdict is shown by: its status and its mode. */
type Verdict = Pick<Verification, "status" | "mode">;

/**
 * The word a request is marked with: `verified`, `held` (failed under
 * `enforce`, so given no delivery) or `failed (delivered)` (failed under
 * `report`). Nothing for a request not checked.
 */
export const mark = (verification: Verdict | null): string | undefined => {
  if (verification === null) {
    return undefined;
  }
  if (verification.status === "verified") {
    return "verified";
  }
  return verification.mode === "enforce" ? "held" : "failed (delivered)";
};

/**
 * The check a verdict carries: typed already when the API gave it
 * (`RequestVerification`), else the JSON the change log carries, read
 * with `Check`'s Schema. One this build cannot read is none.
 */
export const checkOf = (check: unknown): Option.Option<Check> =>
  check instanceof Check ? Option.some(check) : decodeCheck(check);

/** Why a verdict failed, the reason itself, when its check says. */
const reasonOf = (verification: {
  readonly check: unknown;
}): Option.Option<FailureReason> =>
  Option.flatMap(checkOf(verification.check), (check) =>
    check.verdict._tag === "Failed"
      ? Option.some(check.verdict.reason)
      : Option.none(),
  );

/**
 * Why a verdict failed, as one sentence with its preset's hint; `None`
 * when it was verified, or its check cannot be read.
 */
export const reasonSentence = (verification: {
  readonly scheme: string;
  readonly check: unknown;
}): Option.Option<string> =>
  Option.map(reasonOf(verification), (reason) =>
    describedAs(verification.scheme).sentence(reason),
  );

/**
 * What a request's line in a list ends with: two spaces and its mark, or
 * nothing when it was not checked.
 */
export const listSuffix = (verification: Verdict | null): string => {
  const word = mark(verification);
  return word === undefined ? "" : `  ${word}`;
};

/**
 * What a request's line in `dh tail` ends with: its mark, and for a
 * failed one why, as a sentence (`held: No signature matched ...`).
 */
export const tailSuffix = (
  verification:
    (Verdict & { readonly scheme: string; readonly check: unknown }) | null,
): string => {
  const word = mark(verification);
  if (verification === null || word === undefined) {
    return "";
  }
  return Option.match(reasonSentence(verification), {
    onNone: () => `  ${word}`,
    onSome: (said) => `  ${word}: ${said}`,
  });
};

/** The width a wrapped paragraph keeps within, indent included: a terminal's. */
const width = 80;

/**
 * Text wrapped at word breaks to `width`, the first line after `first`
 * and the rest after `rest`, which are as wide as each other.
 */
export const wrap = (text: string, first: string, rest: string): string => {
  const lines: Array<string> = [];
  let line = first;
  let empty = true;
  for (const word of text.split(/\s+/).filter((each) => each !== "")) {
    if (!empty && line.length + 1 + word.length > width) {
      lines.push(line);
      line = rest + word;
    } else {
      line = empty ? line + word : `${line} ${word}`;
    }
    empty = false;
  }
  lines.push(line);
  return lines.join("\n");
};

/**
 * A failed reason as `dh send` tells it, under its line: `x`, the reason
 * in our words, then the preset's hint on lines of its own, all wrapped.
 */
const reasonLines = (scheme: string, reason: FailureReason): string => {
  const preset = presetNamed(scheme);
  const said = sentence(
    reason,
    preset === undefined ? undefined : { title: preset.title },
  );
  const hint = preset?.hints[reason._tag];
  return [
    wrap(said, "  x  ", "     "),
    ...(hint === undefined ? [] : [wrap(hint, "     ", "     ")]),
  ].join("\n");
};

/** How a held request is checked again, once its source's secret is right. */
export const checkAgainHint = (id: string): string =>
  `Once its source's secret is right, check it again: \`dh requests verify ${id}\`.`;

/**
 * Why a verdict failed, under its line as `dh send` tells it: `x`, the
 * reason, and its preset's hint. Nothing when its check cannot be read.
 */
export const reasonBlock = (verification: {
  readonly scheme: string;
  readonly check: unknown;
}): ReadonlyArray<string> =>
  Option.match(reasonOf(verification), {
    onNone: () => [],
    onSome: (reason) => [reasonLines(verification.scheme, reason)],
  });

/**
 * What `dh send` says when ingest held the webhook (401), from the request
 * read back: that it was held, why, and how to check it again.
 */
export const heldAtIngest = (
  id: string,
  verification: { readonly scheme: string; readonly check: unknown },
): string =>
  [
    `Ingest answered 401: held as ${id}`,
    ...reasonBlock(verification),
    checkAgainHint(id),
  ].join("\n");

/**
 * What `dh send` says when ingest held the webhook and it could not be
 * read back (no access to read it, say): what ingest said, and how to
 * read why.
 */
export const heldUnread = (id: string, said: string): string =>
  [
    `Ingest answered 401: ${said} (${id}).`,
    `Read why with \`dh requests get ${id}\`.`,
    checkAgainHint(id),
  ].join("\n");

/**
 * What `dh send` adds about a webhook that failed its check under
 * `report`: it was delivered anyway, and why it failed.
 */
export const deliveredAnyway = (verification: {
  readonly scheme: string;
  readonly check: unknown;
}): string =>
  [
    `It failed verification as ${verification.scheme}, and was delivered anyway: the source reports, and does not enforce.`,
    ...Option.match(reasonOf(verification), {
      onNone: () => [],
      onSome: (reason) => [reasonLines(verification.scheme, reason)],
    }),
  ].join("\n");

/**
 * A request's verdict, as `dh requests get` shows it below its line: what
 * became of it, then each step and the verdict, as `dh verify` prints a
 * check.
 */
export const block = (
  verification: Verdict & { readonly scheme: string; readonly check: unknown },
): string => {
  const outcome =
    verification.status === "verified"
      ? "Verification: verified."
      : verification.mode === "enforce"
        ? "Verification: held, not delivered, because it failed."
        : "Verification: failed, delivered anyway.";
  return Option.match(checkOf(verification.check), {
    onNone: () => outcome,
    onSome: (check) =>
      [
        outcome,
        "",
        ...Verify.report(check, describedAs(verification.scheme))
          .split("\n")
          .map((line) => (line === "" ? "" : `  ${line}`)),
      ].join("\n"),
  });
};

/**
 * What came of a held request checked again, in a few words, for `dh
 * tail`'s line: verified and how many deliveries, released and why, or
 * still held and why.
 */
export const checkedAgainWords = (event: {
  readonly outcome: "verified" | "released" | "held";
  readonly verification: {
    readonly status: Verification["status"];
    readonly mode: Verification["mode"];
    readonly scheme: string;
    readonly check: unknown;
  } | null;
  readonly deliveries: number;
}): string => {
  const given =
    event.deliveries === 0
      ? "sent nowhere"
      : event.deliveries === 1
        ? "1 delivery"
        : `${event.deliveries} deliveries`;
  switch (event.outcome) {
    case "verified":
      return `verified (${event.verification?.scheme ?? "?"}), ${given}`;
    case "released":
      return event.verification === null
        ? `released, its source no longer verifies, ${given}`
        : `released, its source only reports, ${given}`;
    case "held": {
      const why =
        event.verification === null
          ? Option.none<string>()
          : reasonSentence(event.verification);
      return Option.match(why, {
        onNone: () => "still held",
        onSome: (said) => `still held: ${said}`,
      });
    }
  }
};
