/**
 * The use cases for routing: apply a definition to an environment, and read
 * the one in force.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { AppliedRouting } from "../domain/AppliedRouting.ts";
import { RoutingDefinition } from "../domain/RoutingDefinition.ts";
import { RoutingApplied } from "../domain/RoutingEvent.ts";
import { RoutingRepository } from "./RoutingRepository.ts";

export const ApplyRoutingInput = Schema.Struct({
  environmentId: EnvironmentId,
  definition: RoutingDefinition,
});
export type ApplyRoutingInput = typeof ApplyRoutingInput.Type;

export class Routing extends Context.Service<
  Routing,
  {
    /**
     * Replaces the environment's routing with this definition. Webhooks
     * received from then on follow it. Ones already received are not
     * re-routed to other destinations: a connection added or removed
     * changes only new webhooks, until a request is replayed. But a
     * destination given a new URL or timeout keeps its name, and its
     * deliveries still to be sent go to the new URL, with the new timeout.
     */
    readonly apply: (
      input: ApplyRoutingInput,
    ) => Effect.Effect<AppliedRouting, PersistenceError>;

    /** The routing in force. */
    readonly current: Effect.Effect<AppliedRouting, PersistenceError>;
  }
>()("@durablehooks/routing/application/Routing") {
  static readonly layer = Layer.effect(
    Routing,
    Effect.gen(function* () {
      const repository = yield* RoutingRepository;

      const current = repository.load.pipe(
        Effect.map(Option.getOrElse(() => AppliedRouting.none)),
        Effect.withSpan("Routing.current"),
      );

      const apply = Effect.fn("Routing.apply")(function* (
        input: ApplyRoutingInput,
      ) {
        const previous = yield* current;
        const appliedAt = yield* DateTime.now;
        const next = new AppliedRouting({
          version: previous.version + 1,
          appliedAt,
          definition: input.definition,
        });
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": input.environmentId,
          "durablehooks.routing.version": next.version,
        });

        yield* repository.save(next, [
          new RoutingApplied({
            environmentId: input.environmentId,
            version: next.version,
            occurredAt: appliedAt,
            definition: input.definition,
          }),
        ]);
        return next;
      });

      return Routing.of({ apply, current });
    }),
  );
}
