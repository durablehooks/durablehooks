/**
 * Every command and config snippet the dashboard prints about
 * verification (docs/signatures.md, "What a person does"), as `Local.ts`
 * holds those of connecting a machine: each one `dh` runs today, with the
 * flags it takes, written for this environment and this stack, so nothing
 * has to be filled in by hand.
 *
 * A command acts on the environment shown, whatever `dh` was last pointed
 * at: with sign-in off, `--local` (and `-e` for any environment but the
 * stack's own, which `--local` already means); signed in, `-e` and the
 * environment's identifier, since the person may have run `dh use` on
 * another since.
 *
 * A secret is never part of a command: `dh secrets set` asks for it
 * without echo, and `dh verify` reads it from a variable it names.
 *
 * Pure, so every command is a row in a table of tests.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Schema } from "effect";

/** Where `dh` is pointed: `false` on a stack with sign-in off. */
export interface Target {
  readonly signIn: boolean;
  readonly environmentId: string;
}

/** The flags that point a command at this environment. */
export const targetFlags = (target: Target): string =>
  target.signIn
    ? ` -e ${target.environmentId}`
    : target.environmentId === EnvironmentId.local
      ? " --local"
      : ` --local -e ${target.environmentId}`;

/** Where the docs say every command of verifying signatures, and its flags. */
export const cliDocs = "/docs/cli#verifying-signatures";

/** Where the docs say why a check fails, reason by reason, and what to do. */
export const reasonDocs = "/docs/verifying-signatures#reading-why-one-failed";

/** How long the dashboard suggests keeping a rolled secret. */
export const suggestedKeep = "24h";

/** Sets a source's secret: `dh` asks for it, and never echoes it. */
export const setSecret = (target: Target, source: string): string =>
  `dh secrets set ${source}${targetFlags(target)}`;

/** Rolls a source's secret, keeping the old one a day. */
export const rollSecret = (target: Target, source: string): string =>
  `dh secrets roll ${source} --keep ${suggestedKeep}${targetFlags(target)}`;

/** Prints a destination's signing secret, alone. */
export const revealDestination = (
  target: Target,
  destination: string,
): string =>
  `dh secrets reveal --destination ${destination}${targetFlags(target)}`;

/** Gives a destination a new signing secret, keeping the old one a day. */
export const rollDestination = (target: Target, destination: string): string =>
  `dh secrets roll --destination ${destination} --keep ${suggestedKeep}${targetFlags(target)}`;

/** Sends a test event, signed with the source's own secret. */
export const trigger = (
  target: Target,
  source: string,
  event?: string,
  fault?: Fault,
): string =>
  [
    `dh trigger ${source}`,
    event,
    target.signIn ? "--hosted" : undefined,
    fault === undefined ? undefined : `--fault ${fault}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ") + targetFlags(target);

/** Lists the test events a source is offered. */
export const triggerList = (target: Target, source: string): string =>
  `dh trigger ${source} --list${target.signIn ? " --hosted" : ""}${targetFlags(target)}`;

/** Checks one held request again. */
export const verifyRequest = (target: Target, requestId: string): string =>
  `dh requests verify ${requestId}${targetFlags(target)}`;

/** Checks every held request from a source again, a batch at a time. */
export const verifyHeld = (target: Target, source: string): string =>
  `dh requests verify --failed --source ${source}${targetFlags(target)}`;

/**
 * The variable `dh verify` is told to read a source's secret from: the
 * source's name in capitals, with what a variable cannot hold made `_`.
 */
export const secretVariable = (source: string): string =>
  `${source.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_SECRET`;

const isPresetName = Schema.is(Presets.PresetName);

/** A header's value as a shell takes it in double quotes. */
const quoted = (text: string): string =>
  `"${text.replace(/[\\"$`]/g, (character) => `\\${character}`)}"`;

/**
 * Runs the service's own check of a request on the machine, with a secret
 * from a variable, before it is set (`dh verify`): every header the
 * scheme's check reads, as it arrived (whether or not a check of it ran:
 * one held for having no secret took no step), the body saved beside it,
 * and the moment it arrived. Only for a scheme that is a preset, which
 * `--as` names.
 */
export const verifyLocally = (input: {
  readonly scheme: string;
  readonly source: string;
  readonly receivedAt: string;
  /** The request's headers, as they arrived. */
  readonly headers: Readonly<Record<string, string>>;
}): string | undefined => {
  if (!isPresetName(input.scheme)) {
    return undefined;
  }
  const read = Presets.resolve(input.scheme).reads.flatMap((name) => {
    const value = input.headers[name];
    return value === undefined ? [] : [`  -H ${quoted(`${name}: ${value}`)}`];
  });
  return [
    `dh verify --as ${input.scheme} --secret-env ${secretVariable(input.source)}`,
    `  --at ${input.receivedAt}`,
    ...read,
    "  -d @body.json",
  ].join(" \\\n");
};

/**
 * A source's name as a key of the config file's `sources`: quoted, since
 * a name may hold `-` or start with a digit, as `dh secrets set` writes it.
 */
const sourceKey = (source: string): string => JSON.stringify(source);

/**
 * What to add to the config file's `sources` so a source verifies, as
 * `dh secrets set` prints it for a source routing does not verify: the
 * preset of the source's own name if there is one, else the list of them.
 */
export const verifySnippet = (source: string): string => {
  const verify = isPresetName(source)
    ? `"${source}"`
    : `"<${Presets.presetNames.join(" | ")}>"`;
  return `  sources: { ${sourceKey(source)}: { verify: ${verify} } },`;
};

/**
 * What a source in report mode is written as to enforce instead: its
 * preset without `mode`, which is `enforce`, keeping a tolerance that is
 * not the preset's own. `undefined` for a pattern
 * written out, whose `mode: "report"` is taken out where it is.
 */
export const enforceSnippet = (
  source: string,
  preset: string | null,
  /** The tolerance the source has now, if its scheme signs a time. */
  toleranceSeconds: number | null = null,
): string | undefined => {
  if (preset === null) {
    return undefined;
  }
  // A tolerance the person set is theirs to keep: left out, the line
  // would quietly put the preset's own back.
  const custom =
    toleranceSeconds !== null &&
    isPresetName(preset) &&
    Presets.resolve(preset).toleranceSeconds !== toleranceSeconds;
  return custom
    ? `  sources: { ${sourceKey(source)}: { verify: { as: "${preset}", toleranceSeconds: ${toleranceSeconds} } } },`
    : `  sources: { ${sourceKey(source)}: { verify: "${preset}" } },`;
};
