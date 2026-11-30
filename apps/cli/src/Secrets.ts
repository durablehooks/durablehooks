/**
 * The parts of `dh secrets` decided without the API: where a secret is
 * read from, how long `--keep` keeps the old one, which secret `roll`
 * means, and how what the API answers is told to a person. Kept apart from
 * the commands (`commands/Secrets.ts`) so each rule is tested on its own.
 *
 * A source's secret is never printed, only its last four characters. A
 * destination's is printed alone on stdout by `reveal` and `roll`, so
 * `$(dh secrets reveal --destination app)` is the secret and nothing else.
 */
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { maxKeepSeconds } from "@durablehooks/signatures/domain/Rolling";
import { DateTime, Duration, Option, Result, Schema } from "effect";
import { Ago } from "./Ago.ts";
import type { From } from "./SecretInput.ts";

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
    message: `${options.source}'s secret`,
  });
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

/** What a source has, after it was set or rolled. */
export const setLine = (summary: SecretSummary): string => {
  const kept = summary.previous.map(
    (previous) =>
      `the one ending ${previous.lastFour} is accepted until ${at(previous.acceptedUntil)}`,
  );
  return (
    [
      `${summary.name} now has the secret ending ${summary.lastFour}`,
      ...kept,
    ].join("; ") + "."
  );
};

/** A source whose secret was removed. */
export const removedLine = (source: string): string =>
  `Removed ${source}'s secret.`;

const kindWords = { source: "source", destination: "destination" } as const;

/** Every secret an environment has, one line each, previous ones beneath. */
export const listLines = (summaries: ReadonlyArray<SecretSummary>): string => {
  if (summaries.length === 0) {
    return "This environment has no secrets set.";
  }
  const width = Math.max(...summaries.map((summary) => summary.name.length));
  return summaries
    .flatMap((summary) => [
      `${kindWords[summary.kind].padEnd(11)}  ${summary.name.padEnd(width)}  ending ${summary.lastFour}  set ${at(summary.setAt)} by ${summary.setBy}`,
      ...summary.previous.map(
        (previous) =>
          `${"".padEnd(11)}  ${"".padEnd(width)}  ending ${previous.lastFour}  accepted until ${at(previous.acceptedUntil)}`,
      ),
    ])
    .join("\n");
};

/** What `roll --destination` says on stderr, beside the new secret. */
export const rolledDestination = (
  destination: string,
  keptSeconds: number,
  now: DateTime.Utc,
): string =>
  keptSeconds === 0
    ? `${destination} has a new signing secret. The old one is no longer in force.`
    : `${destination} has a new signing secret. The old one stays in force beside it until ${at(DateTime.addDuration(now, Duration.seconds(keptSeconds)))}.`;
