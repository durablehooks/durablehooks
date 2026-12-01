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
 * - `refusedVerify`, the API Worker's check of routing to apply: the first
 *   source whose `verify` the registry refuses, as `InvalidVerify`, which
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
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Option, Result, Schema } from "effect";

const decodeVerify = Schema.decodeUnknownResult(Presets.Verify);

/** Each source whose `verify` the registry refuses, at its path. */
const verifyIssues = (
  definition: RoutingDefinition,
  at: ReadonlyArray<PropertyKey>,
): ReadonlyArray<Schema.FilterIssue> =>
  definition.sourceNames.flatMap((source) => {
    const verify = definition.verifyOf(source);
    if (verify === undefined) {
      return [];
    }
    const decoded = decodeVerify(verify);
    return Result.isSuccess(decoded)
      ? []
      : [
          {
            path: [...at, "sources", source, "verify"],
            issue: decoded.failure.issue,
          },
        ];
  });

/** A routing definition whose every source's `verify` the registry accepts. */
export const CheckedRoutingDefinition = RoutingDefinition.check(
  Schema.makeFilter((definition: RoutingDefinition) =>
    verifyIssues(definition, []),
  ),
);

/** Routing in force, as `CheckedRoutingDefinition` checks its definition. */
export const CheckedAppliedRouting = AppliedRouting.check(
  Schema.makeFilter((applied: AppliedRouting) =>
    verifyIssues(applied.definition, ["definition"]),
  ),
);

/**
 * The first source in a definition whose `verify` the registry refuses,
 * named, with what is wrong; `None` when every one reads.
 */
export const refusedVerify = (
  definition: RoutingDefinition,
): Option.Option<InvalidVerify> =>
  Option.firstSomeOf(
    definition.sourceNames.map((source) => {
      const verify = definition.verifyOf(source);
      if (verify === undefined) {
        return Option.none();
      }
      const decoded = decodeVerify(verify);
      return Result.isSuccess(decoded)
        ? Option.none()
        : Option.some(
            new InvalidVerify({ source, message: decoded.failure.message }),
          );
    }),
  );
