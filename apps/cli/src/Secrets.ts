/**
 * The parts of `dh secrets` decided without the API: where a secret is
 * read from, how long `--keep` keeps the old one, which secret `roll`
 * means, and how what the API answers is told to a person. Kept apart from
 * the commands (`commands/Secrets.ts`) so each rule is tested on its own.
 *
 * A source's secret is never printed, only its last four characters. A
 * destination's is printed alone on stdout by `reveal` and `roll`, so
 * `$(dh secrets reveal --destination app)` is the secret and nothing else.
 *
 * How a source verifies, as routing says, changes what is said of it: a
 * preset's own words when its secret is asked for ("Stripe signing secret
 * (whsec_...)"), what it now verifies with once one is set, and, for a
 * source routing does not verify, what to add to the config file. A
 * source routing says nothing of is told of as before.
 */
import type { SourceVerify } from "@durablehooks/api/Sources";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { maxKeepSeconds } from "@durablehooks/signatures/domain/Rolling";
import { DateTime, Duration, Option, Result, Schema } from "effect";
import { Ago } from "./Ago.ts";
import type { From } from "./SecretInput.ts";
import { verifyWords } from "./SourcesFormat.ts";

/** A flag or argument of `dh secrets` was given something it cannot use. */
export class SecretsUsage extends Schema.TaggedError<SecretsUsage>()(
  "SecretsUsage",
  { message: Schema.String },
) {}

const usage = (message: string) => Result.fail(new SecretsUsage({ message }));

const decodeKeep = Schema.decodeUnknownOption(Ago);

/**
 * How long `--keep` keeps the old secret, in seconds: none when absent, at
 * most seven days, as a number and a unit (`24h`, `7d`).
 */
export const keepSeconds = (
  text: Option.Option<string>,
): Result.Result<number, SecretsUsage> => {
  if (Option.isNone(text)) {
    return Result.succeed(0);
  }
  const decoded = decodeKeep(text.value);
  if (Option.isNone(decoded)) {
    return usage(
      `--keep wants a number and a unit of s, m, h or d, such as 24h or 7d. Got: ${text.value}`,
    );
  }
  const seconds = Math.round(Duration.toSeconds(decoded.value));
  return seconds > maxKeepSeconds
    ? usage(`--keep keeps the old secret 7 days at most. Got: ${text.value}`)
    : Result.succeed(seconds);
};

/**
 * Where a source's new secret is read from: `-` for standard input,
 * `--from-env NAME`, or else asked for. Anything else given where `-` may
 * be is refused: it would be the secret, typed into the shell's history.
 */
export const secretFrom = (options: {
  readonly source: string;
  readonly dash: Option.Option<string>;
  readonly fromEnv: Option.Option<string>;
  /** How routing says the source verifies, which the prompt names. */
  readonly verify?: SourceVerify | undefined;
}): Result.Result<From, SecretsUsage> => {
  if (Option.isSome(options.dash) && options.dash.value !== "-") {
    return usage(
      "The secret is never given as an argument, where it would stay in your shell's history. Leave it out to be asked for it, pipe it in with -, or name the variable that holds it with --from-env NAME.",
    );
  }
  if (Option.isSome(options.dash) && Option.isSome(options.fromEnv)) {
    return usage("Give the secret one way: - or --from-env, not both.");
  }
  if (Option.isSome(options.fromEnv)) {
    return Result.succeed({ _tag: "Variable", name: options.fromEnv.value });
  }
  if (Option.isSome(options.dash)) {
    return Result.succeed({ _tag: "Stdin" });
  }
  return Result.succeed({
    _tag: "Prompt",
    message: promptFor(options.source, options.verify),
  });
};

/**
 * What a source's secret is asked for as: a preset's own words, with what
 * it looks like (`Stripe signing secret (whsec_...)`), else the source's.
 */
export const promptFor = (
  source: string,
  verify: SourceVerify | undefined,
): string => {
  const preset = verify?.preset;
  if (preset === null || preset === undefined) {
    return `${source}'s secret`;
  }
  const label = preset.secret.label;
  return `${preset.title} ${label.charAt(0).toLowerCase()}${label.slice(1)} (${preset.secret.looksLike})`;
};

/** Nothing was given and nobody is at the keyboard to be asked. */
export const noSecret = new SecretsUsage({
  message:
    "No secret was given. Run it in a terminal to be asked for it, pipe it in with -, or name the variable that holds it with --from-env NAME.",
});

/** `--from-env` names a variable that is not set. */
export const unsetVariable = (name: string) =>
  new SecretsUsage({ message: `--from-env ${name}: ${name} is not set.` });

/** Which secret `dh secrets roll` rolls. */
export type RollTarget =
  | { readonly _tag: "Source"; readonly name: string }
  | { readonly _tag: "Destination"; readonly name: string };

/** A source by its argument, or a destination by `--destination`: one. */
export const rollTarget = (options: {
  readonly source: Option.Option<string>;
  readonly destination: Option.Option<string>;
}): Result.Result<RollTarget, SecretsUsage> => {
  if (Option.isSome(options.source) && Option.isSome(options.destination)) {
    return usage(
      "Roll a source's secret (dh secrets roll <source>) or a destination's (dh secrets roll --destination <name>), not both at once.",
    );
  }
  if (Option.isSome(options.source)) {
    return Result.succeed({ _tag: "Source", name: options.source.value });
  }
  if (Option.isSome(options.destination)) {
    return Result.succeed({
      _tag: "Destination",
      name: options.destination.value,
    });
  }
  return usage(
    "Which secret? Name a source (dh secrets roll <source>) or a destination (dh secrets roll --destination <name>).",
  );
};

const at = (time: DateTime.Utc) => DateTime.formatIso(time);

/**
 * What a source has, after it was set or rolled: what it now verifies
 * with, when routing verifies it (`Set. stripe now verifies with the
 * secret ending 9f2c.`), else the secret it has.
 */
export const setLine = (
  summary: SecretSummary,
  verify?: SourceVerify,
): string => {
  const kept = summary.previous.map(
    (previous) =>
      `the one ending ${previous.lastFour} is accepted until ${at(previous.acceptedUntil)}`,
  );
  const first =
    verify === undefined
      ? `${summary.name} now has the secret ending ${summary.lastFour}`
      : `Set. ${summary.name} now verifies with the secret ending ${summary.lastFour}`;
  return [first, ...kept].join("; ") + ".";
};

const isPresetName = Schema.is(Presets.PresetName);

/**
 * What a source routing does not verify is told when its secret is set,
 * on stderr: the secret is kept, checks nothing yet, and what to add to
 * the config file so it does. A source named as a preset is offered that
 * preset.
 */
export const notVerified = (source: string): string => {
  const verify = isPresetName(source)
    ? `"${source}"`
    : `"<${Presets.presetNames.join(" | ")}>"`;
  return [
    `Routing does not verify ${source}, so its secret checks nothing yet. To verify its webhooks, add it to the config file's sources and run \`dh apply\`:`,
    // Quoted: a name may hold `-` or start with a digit.
    `  sources: { ${JSON.stringify(source)}: { verify: ${verify} } },`,
  ].join("\n");
};

/** A source whose secret was removed. */
export const removedLine = (source: string): string =>
  `Removed ${source}'s secret.`;

const kindWords = { source: "source", destination: "destination" } as const;

/** How a source verifies, after its line, as `list` says it. */
const verifyNote = (verify: SourceVerify | undefined): string =>
  verify === undefined
    ? ""
    : `  ${verifyWords(verify)}${verify.mode === "report" ? ", in report mode" : ""}`;

/**
 * Every secret an environment has, one line each, previous ones beneath;
 * a source's line ends with how routing says it verifies (`verifies`, by
 * name). A source that verifies and has no secret is listed too, at the
 * end, as having none: every webhook from it fails.
 */
export const listLines = (
  summaries: ReadonlyArray<SecretSummary>,
  verifies: ReadonlyMap<string, SourceVerify> = new Map(),
): string => {
  const set = new Set(
    summaries
      .filter((summary) => summary.kind === "source")
      .map((summary) => summary.name),
  );
  const missing = [...verifies.keys()].filter((name) => !set.has(name)).sort();
  if (summaries.length === 0 && missing.length === 0) {
    return "This environment has no secrets set.";
  }
  const width = Math.max(
    ...summaries.map((summary) => summary.name.length),
    ...missing.map((name) => name.length),
  );
  return [
    ...summaries.flatMap((summary) => [
      `${kindWords[summary.kind].padEnd(11)}  ${summary.name.padEnd(width)}  ending ${summary.lastFour}  set ${at(summary.setAt)} by ${summary.setBy}${summary.kind === "source" ? verifyNote(verifies.get(summary.name)) : ""}`,
      ...summary.previous.map(
        (previous) =>
          `${"".padEnd(11)}  ${"".padEnd(width)}  ending ${previous.lastFour}  accepted until ${at(previous.acceptedUntil)}`,
      ),
    ]),
    ...missing.map(
      (name) =>
        `${"source".padEnd(11)}  ${name.padEnd(width)}  no secret${verifyNote(verifies.get(name))}: every webhook from it fails`,
    ),
  ].join("\n");
};

/** What `roll --destination` says on stderr, beside the new secret. */
export const rolledDestination = (
  destination: string,
  keptSeconds: number,
  now: DateTime.Utc,
): string =>
  keptSeconds === 0
    ? `${destination} has a new signing secret, and it is the only one: no older one is in force.`
    : `${destination} has a new signing secret. The old one stays in force beside it until ${at(DateTime.addDuration(now, Duration.seconds(keptSeconds)))}.`;
