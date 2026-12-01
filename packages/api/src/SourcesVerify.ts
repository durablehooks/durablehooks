/**
 * Routing checked as the API checks it: the routing context's
 * `RoutingDefinition`, with every source's `verify` read with the
 * signatures context's registry (`Presets.Verify`).
 *
 * The routing context keeps a source's `verify` as it was written and does
 * not read it, and neither context imports the other (docs/signatures.md,
 * "Where a source's `verify` is kept"). This contract may import both, so
 * it is where the two are put together, three ways:
 *
 * - `refusedVerify`, the API Worker's check of routing to apply, and the
 *   object's: the first source that says something a source does not take
 *   (a misspelt `verfiy`, kept by `RoutingDefinition` so it can be refused
 *   here), or whose `verify` the registry refuses, a key no form of it
 *   takes included, as `InvalidVerify`, which
 *   the API answers 400 with a body that names the source and says what
 *   is wrong in the registry's words. The apply endpoint takes a plain
 *   `RoutingDefinition`, so that this is what every client is told: a
 *   payload that does not decode is answered with an empty 400.
 * - `CheckedRoutingDefinition`, the same check as a Schema, at
 *   `sources.<name>.verify`: what `dh apply` checks a config file with
 *   before it asks.
 * - `CheckedAppliedRouting`, what the routing in force is answered as.
 *
 * The environment's object checks again before it applies routing
 * (`InvalidVerify`), so the check holds for a caller that skips the API's.
 * The Type is the routing context's own throughout, so a client builds a
 * `RoutingDefinition` as it always has; only what it may say is narrower.
 */
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import {
  RoutingDefinition,
  unknownKeys,
} from "@durablehooks/routing/domain/RoutingDefinition";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Option, Result, Schema, type SchemaIssue } from "effect";

/**
 * `verify` read as routing to apply is read: a key no form takes is
 * refused (`toleranceSecond`), where the default would drop it and the
 * setting would silently not apply. Routing in force is read with the
 * default, so what was stored before this was checked still reads.
 */
const decodeVerifyToApply = Schema.decodeUnknownResult(Presets.Verify, {
  onExcessProperty: "error",
});
const decodeVerifyInForce = Schema.decodeUnknownResult(Presets.Verify);

/** What is wrong with each source of a definition: an issue at its path. */
interface Refusal {
  readonly source: string;
  readonly path: ReadonlyArray<PropertyKey>;
  readonly issue: string | SchemaIssue.Issue;
  readonly message: string;
}

/**
 * Each source that says something routing does not take (a key a source
 * does not take, such as `verfiy`), or whose `verify` the registry
 * refuses, in order. `toApply` reads `verify` strictly.
 */
const refusals = (
  definition: RoutingDefinition,
  toApply: boolean,
): ReadonlyArray<Refusal> => {
  const unknown = toApply
    ? unknownKeys(definition).flatMap((found) =>
        found.part === "source"
          ? [
              {
                source: found.at.slice("sources.".length),
                path: ["sources", found.at.slice("sources.".length), found.key],
                issue: found.problem,
                message: found.problem,
              },
            ]
          : [],
      )
    : [];
  const decode = toApply ? decodeVerifyToApply : decodeVerifyInForce;
  const verifies = definition.sourceNames.flatMap((source) => {
    const verify = definition.verifyOf(source);
    if (verify === undefined) {
      return [];
    }
    const decoded = decode(verify);
    return Result.isSuccess(decoded)
      ? []
      : [
          {
            source,
            path: ["sources", source, "verify"],
            issue: decoded.failure.issue,
            message: decoded.failure.message,
          },
        ];
  });
  return [...unknown, ...verifies];
};

const issuesOf = (
  found: ReadonlyArray<Refusal>,
  at: ReadonlyArray<PropertyKey>,
): ReadonlyArray<Schema.FilterIssue> =>
  found.map((refusal) => ({
    path: [...at, ...refusal.path],
    issue: refusal.issue,
  }));

/**
 * A routing definition to apply whose every source says only what a
 * source takes, and whose every `verify` the registry accepts.
 */
export const CheckedRoutingDefinition = RoutingDefinition.check(
  Schema.makeFilter((definition: RoutingDefinition) =>
    issuesOf(refusals(definition, true), []),
  ),
);

/** Routing in force, its every `verify` read as it was stored. */
export const CheckedAppliedRouting = AppliedRouting.check(
  Schema.makeFilter((applied: AppliedRouting) =>
    issuesOf(refusals(applied.definition, false), ["definition"]),
  ),
);

/**
 * The first source in a definition to apply that says what a source does
 * not take, or whose `verify` the registry refuses, named, with what is
 * wrong; `None` when every one reads.
 */
export const refusedVerify = (
  definition: RoutingDefinition,
): Option.Option<InvalidVerify> => {
  const [first] = refusals(definition, true);
  return first === undefined
    ? Option.none()
    : Option.some(
        new InvalidVerify({ source: first.source, message: first.message }),
      );
};
