/**
 * A routing definition as it stands in an environment: which version it
 * is, when it was applied, and what was added to it one at a time since a
 * definition was last applied whole. What the API serves and `dh` and the
 * dashboard show, so it is a value of the domain, not of the use case that
 * applies it.
 */
import { Schema } from "effect";
import { Added, AddedField } from "./Added.ts";
import { RoutingDefinition } from "./RoutingDefinition.ts";

/** A definition as it stands in an environment. */
export class AppliedRouting extends Schema.Class<AppliedRouting>(
  "@durablehooks/routing/AppliedRouting",
)({
  /**
   * 0 until routing is first applied or connected, then 1, 2, 3 with each
   * version.
   */
  version: Schema.Int,
  /** When this version came into force; `null` before the first. */
  appliedAt: Schema.NullOr(Schema.DateTimeUtc),
  definition: RoutingDefinition,
  /**
   * What was added one at a time since a definition was last applied
   * whole (`Added.ts`): what a config file that leaves it out is behind.
   * Nothing on routing stored or served before it existed.
   */
  added: AddedField,
}) {
  /** What an environment has before anything is applied to it. */
  static readonly none = new AppliedRouting({
    version: 0,
    appliedAt: null,
    definition: RoutingDefinition.empty,
    added: Added.none,
  });
}
