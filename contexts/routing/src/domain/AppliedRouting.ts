/**
 * A routing definition as it stands in an environment: which version it
 * is, when it was applied, and what was added to it one at a time since a
 * definition was last applied whole. What the API serves and `dh` and the
 * dashboard show, so it is a value of the domain, not of the use case that
 * applies it.
 */
import { Action, internal } from "./Actions.ts";
import { EndpointGeneration } from "@durablehooks/kernel/EndpointGeneration";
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
  /** Disclosed only by the authorized API read, never persisted. */
  slackAction: Schema.optionalKey(Action),
  /** When this version came into force; `null` before the first. */
  appliedAt: Schema.NullOr(Schema.DateTimeUtc),
  definition: RoutingDefinition,
  endpointGenerations: Schema.optionalKey(
    Schema.Record(Schema.String, EndpointGeneration),
  ),
  /**
   * What was added one at a time since a definition was last applied
   * whole (`Added.ts`): what a config file that leaves it out is behind.
   * Nothing on routing stored or served before it existed.
   */
  added: AddedField,
}) {
  /** Copy only continuously installed subscribers. A new name (including
   * one removed in a previous version) starts at the next committed version.
   * A pre-migration subscriber keeps its unversioned key until removed. */
  generationsFor(definition: RoutingDefinition) {
    const generations: Record<string, EndpointGeneration> = {};
    for (const [name, target] of Object.entries(definition.destinations)) {
      if (!target.events) continue;
      const previous = this.definition.destinations[name];
      // HTTP address corrections follow the subscription. Switching to
      // or from a privileged action retires it, as does changing actions.
      const continuous =
        previous?.events &&
        (previous.url === target.url ||
          (!internal(previous.url) && !internal(target.url)));
      const generation = continuous
        ? this.endpointGenerations?.[name]
        : EndpointGeneration.make(this.version + 1);
      if (generation !== undefined) generations[name] = generation;
    }
    // An empty map remembers that this environment can have retired
    // subscribers, even when all current destinations are receiving routes.
    return this.endpointGenerations === undefined &&
      !Object.values(this.definition.destinations).some((d) => d.events) &&
      Object.keys(generations).length === 0
      ? {}
      : { endpointGenerations: generations };
  }

  /** What an environment has before anything is applied to it. */
  static readonly none = new AppliedRouting({
    version: 0,
    appliedAt: null,
    definition: RoutingDefinition.empty,
    added: Added.none,
  });
}
