/**
 * The use cases for routing: apply a definition to an environment whole,
 * connect one source to one destination, and read the routing in force.
 *
 * Both writes are made only over the version they read (the port's
 * `save`), so neither overwrites a change that landed in between: one that
 * lost reads again, decides again on what is there now, and tries again,
 * a few times, and then fails rather than write over it.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import * as Added from "../domain/Added.ts";
import { AppliedRouting } from "../domain/AppliedRouting.ts";
import { connect as connectTo, ConnectRequest } from "../domain/Connect.ts";
import {
  Connection,
  RoutingDefinition,
  Destination,
  type Subscription,
  subscriptionName,
} from "../domain/RoutingDefinition.ts";
import { RoutingApplied } from "../domain/RoutingEvent.ts";
import type { SourceExists } from "./SourceExists.ts";
import { DestinationExists } from "./DestinationExists.ts";
import type { DestinationNotFound } from "./DestinationNotFound.ts";
import { RoutingAhead } from "./RoutingAhead.ts";
import { RoutingRepository } from "./RoutingRepository.ts";

/** A reviewed addition cannot silently move to the next routing version
 * when a compare-and-swap loses to a concurrent edit. */
export const checkVersion = (
  version: number,
  expectedVersion: number | undefined,
) =>
  expectedVersion !== undefined && expectedVersion !== version
    ? Effect.fail(
        new RoutingAhead({
          version,
          destinations: [],
          connections: [],
          message: "Routing changed. Preview again.",
        }),
      )
    : Effect.void;

export const ApplyRoutingInput = Schema.Struct({
  environmentId: EnvironmentId,
  definition: RoutingDefinition,
  /** A reviewed replacement also requires all verification secrets at commit. */
  expectedVersion: Schema.optional(Schema.Int),
  protectAdditions: Schema.optionalKey(Schema.Boolean),
  /**
   * Apply it even if it leaves out what was added one at a time since a
   * definition was last applied whole, which it then removes.
   */
  force: Schema.optionalKey(Schema.Boolean),
});
export type ApplyRoutingInput = typeof ApplyRoutingInput.Type;

export const ConnectInput = Schema.Struct({
  environmentId: EnvironmentId,
  ...ConnectRequest.fields,
  expectedVersion: Schema.optional(Schema.Int),
  /** Who asked, as the API labels its caller. */
  by: Schema.String,
});
export type ConnectInput = typeof ConnectInput.Type;

/** Only the winning write created a connection. Older objects return
 * plain routing during a rolling deployment, so absence means unknown. */
export class ConnectedRouting extends AppliedRouting.extend<ConnectedRouting>(
  "ConnectedRouting",
)({
  created: Schema.optionalKey(Schema.Boolean),
}) {}

/** How many times a write that lost to another is decided again. */
const tries = 5;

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
     *
     * Refused (`RoutingAhead`), changing nothing, if the definition leaves
     * out a destination or a connection added one at a time since a
     * definition was last applied whole, unless `force`. Once applied,
     * nothing is added outside it.
     */
    readonly apply: (
      input: ApplyRoutingInput,
    ) => Effect.Effect<AppliedRouting, RoutingAhead | PersistenceError>;

    /**
     * Sends a source's webhooks to a destination, adding the destination
     * if it is new (`Connect.ts`), as a new version of routing, and records
     * in `added` what it added. A connection already there changes nothing,
     * and answers the routing in force.
     */
    readonly connect: (
      input: ConnectInput,
    ) => Effect.Effect<
      ConnectedRouting,
      | DestinationNotFound
      | DestinationExists
      | SourceExists
      | RoutingAhead
      | PersistenceError
    >;

    readonly subscribe: (
      environmentId: EnvironmentId,
      subscription: Subscription,
      by: string,
      expectedVersion?: number,
    ) => Effect.Effect<
      AppliedRouting,
      DestinationExists | RoutingAhead | PersistenceError
    >;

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

      /**
       * Runs `step` until it has written, or found nothing to write: it
       * answers `undefined` when its write lost to another.
       */
      const untilWritten = <A, E>(
        operation: string,
        step: Effect.Effect<A | undefined, E>,
      ) =>
        Effect.gen(function* () {
          for (let attempt = 1; attempt <= tries; attempt++) {
            const done = yield* step;
            if (done !== undefined) {
              return done;
            }
          }
          return yield* new PersistenceError({
            operation,
            cause: new Error(
              `Routing changed under each of ${tries} tries to write it`,
            ),
          });
        });

      /** What a definition leaves out of `added`, said as it is refused. */
      const ahead = (previous: AppliedRouting, out: Added.LeftOut) =>
        new RoutingAhead({
          version: previous.version,
          ...(out.sources.length ? { sources: out.sources } : {}),
          destinations: out.destinations.flatMap((name) => {
            const target = previous.definition.target(name);
            return target === undefined
              ? []
              : [
                  {
                    name,
                    url: target.url,
                    via: target.via,
                    ...(previous.definition.destinations[name]?.events
                      ? {
                          events:
                            previous.definition.destinations[name]?.events,
                        }
                      : {}),
                  },
                ];
          }),
          connections: out.connections.map((connection) => ({
            source: connection.source,
            destination: connection.destination,
          })),
          message: `The definition leaves out what was added since routing was last applied whole: ${[
            ...out.sources.map((s) => `verification for ${s.name}`),
            ...out.destinations.map((name) => `destination ${name}`),
            ...out.connections.map(
              (connection) =>
                `connection ${connection.source} -> ${connection.destination}`,
            ),
          ].join(", ")}.`,
        });

      const apply = Effect.fn("Routing.apply")(function* (
        input: ApplyRoutingInput,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": input.environmentId,
        });
        const applied = yield* untilWritten(
          "Routing.apply",
          Effect.gen(function* () {
            const previous = yield* current;
            // Recheck on every compare-and-swap retry, including forced writes.
            yield* checkVersion(previous.version, input.expectedVersion);
            if (input.force !== true) {
              const out = Added.leftOut(previous.added, input.definition);
              if (!Added.isNothing(out)) {
                return yield* ahead(previous, out);
              }
            }
            const appliedAt = yield* DateTime.now;
            const next = new AppliedRouting({
              ...previous.generationsFor(input.definition),
              version: previous.version + 1,
              appliedAt,
              definition: input.definition,
              added:
                input.protectAdditions &&
                input.expectedVersion !== undefined &&
                !input.force
                  ? Added.protect(
                      previous.added,
                      previous.definition,
                      input.definition,
                    )
                  : Added.Added.none,
            });
            const events = [
              new RoutingApplied({
                environmentId: input.environmentId,
                version: next.version,
                occurredAt: appliedAt,
                definition: input.definition,
              }),
            ];
            const wrote = yield* input.expectedVersion === undefined
              ? repository.save(next, events, previous.version)
              : repository.saveReviewed(
                  next,
                  events,
                  previous.version,
                  input.definition.sourceNames.filter(
                    (name) => input.definition.verifyOf(name) !== undefined,
                  ),
                );
            if (wrote === "MissingSecret") {
              return yield* new RoutingAhead({
                version: previous.version,
                destinations: [],
                connections: [],
                message: "A required source secret is missing. Preview again.",
              });
            }
            return wrote ? next : undefined;
          }),
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.routing.version": applied.version,
        });
        return applied;
      });

      const connect = Effect.fn("Routing.connect")(function* (
        input: ConnectInput,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": input.environmentId,
        });
        const request = {
          source: input.source,
          ...(input.verify !== undefined ? { verify: input.verify } : {}),
          ...(input.exclusive ? { exclusive: true } : {}),
          destination: input.destination,
          ...(input.url === undefined ? {} : { url: input.url }),
          ...(input.via === undefined ? {} : { via: input.via }),
        };
        const connected = yield* untilWritten(
          "Routing.connect",
          Effect.gen(function* () {
            const previous = yield* current;
            yield* checkVersion(previous.version, input.expectedVersion);
            const result = yield* Effect.fromResult(
              connectTo(previous.definition, request),
            );
            if (
              result.destination === undefined &&
              result.connection === undefined
            ) {
              return new ConnectedRouting({ ...previous, created: false });
            }
            const appliedAt = yield* DateTime.now;
            const next = new AppliedRouting({
              ...previous.generationsFor(result.definition),
              version: previous.version + 1,
              appliedAt,
              definition: result.definition,
              added: Added.including(previous.added, result),
            });
            const wrote = yield* repository.save(
              next,
              [
                new RoutingApplied({
                  environmentId: input.environmentId,
                  version: next.version,
                  occurredAt: appliedAt,
                  definition: result.definition,
                  connected: new Connection({
                    source: input.source,
                    destination: input.destination,
                  }),
                  by: input.by,
                }),
              ],
              previous.version,
            );
            return wrote
              ? new ConnectedRouting({
                  ...next,
                  created: result.connection !== undefined,
                })
              : undefined;
          }),
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.routing.version": connected.version,
        });
        return connected;
      });

      const subscribe = Effect.fn("Routing.subscribe")(function* (
        environmentId: EnvironmentId,
        input: Subscription,
        by: string,
        expectedVersion?: number,
      ) {
        const name = subscriptionName(input);
        return yield* untilWritten(
          "Routing.subscribe",
          Effect.gen(function* () {
            const previous = yield* current;
            yield* checkVersion(previous.version, expectedVersion);
            const existing = previous.definition.destinations[name];
            if (existing) {
              if (
                existing.url === input.url &&
                existing.events?.length === input.events.length &&
                existing.events.every(
                  (event, index) => event === input.events[index],
                )
              )
                return previous;
              return yield* new DestinationExists({
                name,
                message:
                  "This endpoint already exists. Choose another name or update it in your config.",
              });
            }
            const definition = new RoutingDefinition({
              ...previous.definition,
              destinations: {
                ...previous.definition.destinations,
                [name]: new Destination({
                  url: input.url,
                  events: input.events,
                }),
              },
            });
            const appliedAt = yield* DateTime.now;
            const next = new AppliedRouting({
              ...previous.generationsFor(definition),
              definition,
              appliedAt,
              version: previous.version + 1,
              added: Added.including(previous.added, { destination: name }),
            });
            const saved = yield* repository.save(
              next,
              [
                new RoutingApplied({
                  environmentId,
                  definition,
                  occurredAt: appliedAt,
                  version: next.version,
                  by,
                }),
              ],
              previous.version,
            );
            return saved ? next : undefined;
          }),
        );
      });
      return Routing.of({ apply, connect, subscribe, current });
    }),
  );
}
