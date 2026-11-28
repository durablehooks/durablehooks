/**
 * A routing definition as it stands in an environment: which version it
 * is, and when it was applied. What the API serves and `dh` and the
 * dashboard show, so it is a value of the domain, not of the use case that
 * applies it.
 */
import { Schema } from "effect";
import { RoutingDefinition } from "./RoutingDefinition.ts";

/** A definition as it stands in an environment. */
export class AppliedRouting extends Schema.Class<AppliedRouting>(
  "@durablehooks/routing/AppliedRouting",
)({
  /** 0 until a definition is applied, then 1, 2, 3 with each one. */
  version: Schema.Int,
  /** `null` until a definition is applied. */
  appliedAt: Schema.NullOr(Schema.DateTimeUtc),
  definition: RoutingDefinition,
}) {
  /** What an environment has before anything is applied to it. */
  static readonly none = new AppliedRouting({
    version: 0,
    appliedAt: null,
    definition: RoutingDefinition.empty,
  });
}
