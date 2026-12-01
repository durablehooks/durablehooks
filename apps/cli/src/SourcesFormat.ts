/**
 * How a source's verification is told in a terminal (docs/signatures.md,
 * "What a person does"): in words (`verifies as stripe`), what `dh apply`
 * warns of once routing is applied, and the sources `dh routing` lists
 * beside its connections. Kept apart from the commands so the text is
 * tested without running one.
 *
 * What a source says is read the way the service reads it: a `verify` from
 * routing with the registry (`Presets`), then described in the API's own
 * words (`Sources.verifyOf`), so `dh routing`, which reads only routing,
 * and `dh apply`, which reads the sources' overview, say the same.
 *
 * Routing that says nothing of how a source verifies prints nothing here:
 * an environment with no `sources` reads exactly as it did.
 */
import {
  type SourceOverview,
  type SourcesOverview,
  type SourceVerify,
  verifyOf,
} from "@durablehooks/api/Sources";
import { SourceName } from "@durablehooks/routing/domain/Names";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { titles } from "@durablehooks/signatures/domain/Patterns";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Option, Schema } from "effect";

const decodeVerify = Schema.decodeUnknownOption(Presets.Verify);
const isSourceName = Schema.is(SourceName);

/**
 * How routing says a source verifies, in the API's words: `None` when it
 * says nothing; a `verify` this build cannot read is `Some(undefined)`.
 */
export const verifyIn = (
  definition: RoutingDefinition,
  source: string,
): Option.Option<SourceVerify | undefined> => {
  const verify = isSourceName(source) ? definition.verifyOf(source) : undefined;
  if (verify === undefined) {
    return Option.none();
  }
  return Option.some(
    Option.getOrUndefined(
      Option.map(decodeVerify(verify), (decoded) =>
        verifyOf(Presets.resolve(decoded)),
      ),
    ),
  );
};

/** Every source routing says verifies, by name, as `verifyIn` reads it. */
export const verifiesIn = (
  definition: RoutingDefinition,
): ReadonlyMap<string, SourceVerify> =>
  new Map(
    definition.sourceNames.flatMap((source) =>
      Option.match(verifyIn(definition, source), {
        onNone: () => [],
        onSome: (verify) =>
          verify === undefined ? [] : [[source, verify] as const],
      }),
    ),
  );

/**
 * How a source verifies, after its name: `verifies as stripe` for a
 * preset, `verifies with an HMAC signature` for a pattern written out.
 */
export const verifyWords = (verify: SourceVerify): string =>
  verify.preset === null
    ? `verifies with ${titles[verify.pattern as keyof typeof titles] ?? verify.pattern}`
    : `verifies as ${verify.preset.name}`;

/** What `dh secrets set <source>` would be run as, for a person to copy. */
export const setCommand = (source: string): string =>
  `  dh secrets set ${source}`;

/**
 * What `dh apply` warns of for a source, on stderr, or nothing: one that
 * verifies with no secret (every webhook from it will be held, or under
 * `report` fail and be delivered anyway), with the command that sets one;
 * and one in report mode, which delivers what fails.
 */
export const applyWarning = (source: SourceOverview): string | undefined => {
  const verify = source.verify;
  if (verify === null) {
    return undefined;
  }
  const how = verifyWords(verify);
  if (source.secret === null) {
    return verify.mode === "enforce"
      ? `${source.name} ${how} and has no secret: every webhook from it will be held.\n${setCommand(source.name)}`
      : `${source.name} ${how} in report mode and has no secret: every webhook from it will fail verification, and be delivered anyway.\n${setCommand(source.name)}`;
  }
  return verify.mode === "report"
    ? `${source.name} ${how} in report mode: a webhook that fails verification is delivered anyway.`
    : undefined;
};

/** Every warning `dh apply` gives, one source after another. */
export const applyWarnings = (
  overview: SourcesOverview,
): ReadonlyArray<string> =>
  overview.sources.flatMap((source) => {
    const warning = applyWarning(source);
    return warning === undefined ? [] : [warning];
  });

/**
 * The sources routing says something of, as `dh routing` lists them below
 * its connections: each with how it verifies. Empty when routing has no
 * `sources`, so `dh routing` prints what it always did.
 */
export const routingSources = (
  definition: RoutingDefinition,
): ReadonlyArray<string> => {
  const names = definition.sourceNames;
  if (names.length === 0) {
    return [];
  }
  const width = Math.max(...names.map((name) => name.length));
  return [
    "",
    "Sources",
    ...names.map((name) => {
      const said = Option.match(verifyIn(definition, name), {
        onNone: () => "does not verify",
        onSome: (verify) =>
          verify === undefined
            ? "verifies in a way this dh cannot read: update dh"
            : `${verifyWords(verify)}${verify.mode === "report" ? ", in report mode: what fails is delivered anyway" : ""}`,
      });
      return `  ${name.padEnd(width)}  ${said}`;
    }),
  ];
};
