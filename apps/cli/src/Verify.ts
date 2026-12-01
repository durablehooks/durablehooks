/**
 * The parts of `dh verify` that are decided without checking anything:
 * which preset `--as` names, when `--at` says the webhook arrived, and how
 * a check is told to a person. Kept apart from the command
 * (`commands/Verify.ts`) so each rule is tested on its own.
 *
 * `dh verify` runs the service's own check on the machine, with the
 * registry the service reads, so what it prints is what the service would
 * find: each step, passed or not, then the verdict as a sentence, with
 * the preset's hint when it failed. It never prints a signature, and never
 * the secret: only its last four characters.
 */
import type { Check, Step } from "@durablehooks/signatures/domain/Check";
import { duration } from "@durablehooks/signatures/domain/FailureReason";
import type { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import { DateTime, Option, Result, Schema } from "effect";

/** A flag of `dh verify` was given something it cannot use. */
export class VerifyUsage extends Schema.TaggedError<VerifyUsage>()(
  "VerifyUsage",
  { message: Schema.String },
) {}

const isPresetName = Schema.is(Presets.PresetName);

/** The preset `--as` names, or the list of those there are. */
export const presetName = (
  text: string,
): Result.Result<Presets.PresetName, VerifyUsage> =>
  isPresetName(text)
    ? Result.succeed(text)
    : Result.fail(
        new VerifyUsage({
          message: `--as wants one of ${Presets.presetNames.join(", ")}. Got: ${text}`,
        }),
      );

/** When the webhook is taken to have arrived: `--at`, else `now`. */
export const arrivedAt = (
  text: Option.Option<string>,
  now: DateTime.Utc,
): Result.Result<DateTime.Utc, VerifyUsage> => {
  if (Option.isNone(text)) {
    return Result.succeed(now);
  }
  const parsed = DateTime.make(text.value);
  return Option.isSome(parsed)
    ? Result.succeed(DateTime.toUtc(parsed.value))
    : Result.fail(
        new VerifyUsage({
          message: `--at wants a time such as 2025-01-01T12:00:00Z. Got: ${text.value}`,
        }),
      );
};

/** No secret was given, and nobody is at the keyboard to be asked. */
export const noSecret = new VerifyUsage({
  message:
    "Give the secret with --secret-env NAME, the environment variable that holds it, or run dh verify in a terminal to be asked for it.",
});

/** `--secret-env` names a variable that is not set. */
export const unsetVariable = (name: string) =>
  new VerifyUsage({ message: `--secret-env ${name}: ${name} is not set.` });

const secretWords = (label: KeyLabel): string =>
  label.lastFour === "" ? "the secret" : `the secret ending ${label.lastFour}`;

const readingWords = {
  signature: "signatures",
  timestamp: "the timestamp",
  id: "the id",
  token: "the token",
  credentials: "the credentials",
} as const;

/** One step, as a line: whether it passed, then what it found. */
export const stepLine = (step: Step): string => {
  const mark = step.passed ? "ok" : "x ";
  switch (step._tag) {
    case "HeaderFound":
      return step.passed
        ? `${mark}  Found ${step.header}.`
        : `${mark}  No ${step.header} header.`;
    case "HeaderRead": {
      if (!step.passed) {
        return `${mark}  Could not read ${readingWords[step.reading]} in ${step.header}.`;
      }
      if (step.reading === "signature" && step.count !== undefined) {
        const count =
          step.count === 1 ? "1 signature" : `${step.count} signatures`;
        return `${mark}  Read ${count} in ${step.header}.`;
      }
      return `${mark}  Read ${readingWords[step.reading]} in ${step.header}.`;
    }
    case "TimestampWithin": {
      const when = step.differenceSeconds >= 0 ? "before" : "after";
      return `${mark}  Signed ${step.signedAt}, ${duration(step.differenceSeconds)} ${when} it arrived at ${step.arrivedAt}; ${duration(step.toleranceSeconds)} allowed.`;
    }
    case "SignatureMatched":
      return step.matched === null
        ? `${mark}  No ${step.compared} matched ${step.tried.map(secretWords).join(" or ")}.`
        : `${mark}  The ${step.compared} matched ${secretWords(step.matched)}.`;
  }
};

/**
 * What a check's verdict is told with: the scheme's name and how it says
 * a reason. A `Scheme` is one, and so is `VerdictFormat.describedAs`, for
 * a check read back from a request, which keeps only the scheme's name.
 */
export type Described = Pick<Scheme, "name" | "sentence">;

/** The verdict as a sentence, with the preset's hint when it failed. */
export const verdictLine = (check: Check, scheme: Described): string =>
  check.verdict._tag === "Verified"
    ? `Verified as ${scheme.name}, with ${secretWords(check.verdict.key)}.`
    : `Not verified as ${scheme.name}. ${scheme.sentence(check.verdict.reason)}`;

/** A whole check, as `dh verify` prints it. */
export const report = (check: Check, scheme: Described): string =>
  [...check.steps.map(stepLine), "", verdictLine(check, scheme)].join("\n");
