/**
 * Where Acme sends, and the routing that must be in force first.
 *
 * Where ingest is, Acme asks the API (`GET /v1/addresses`), as `dh` does,
 * and the environment's address is its slug, from the API too. A local
 * stack with sign-in off has no directory, so there, and only there, the
 * address is the identifier itself (`local` for the stack's default).
 *
 * The routing the scenarios need is applied by Acme itself: if what is in
 * force differs, it is replaced. Both answers are kept for ten minutes in
 * the isolate, so runs close together spend no fetch on either; a run that
 * cannot confirm the routing sends nothing, as its events would be judged
 * against routing that may not be there. Only a run asks: a tick, which
 * only checks, needs neither.
 *
 * What could not be learnt fails with a sentence of Acme's own
 * (`TargetError`), which a run answers its caller with.
 */
import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";
import * as Routing from "../domain/Routing.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import { Service } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** How long an answer about where to send, or the routing, is kept. */
const keptMillis = 10 * 60_000;

/** The default environment of a local stack, addressed as `local`. */
const localEnvironment = "env_00000000000000000000000000";

/** What became of the routing: confirmed within ten minutes, read and the same, or applied. */
export type RoutingState = "confirmed" | "unchanged" | "applied";

/** Where to send, or the routing, could not be made sure of: why, in a sentence. */
export class TargetError extends Schema.TaggedError<TargetError>()(
  "TargetError",
  { message: Schema.String },
) {}

interface Kept {
  readonly base: { readonly value: string; readonly at: number } | null;
  readonly routingAt: number | null;
}

export class Target extends Context.Service<
  Target,
  {
    /**
     * `<ingest origin>/in/<address>`: as learnt now, or, if it cannot be,
     * as last learnt.
     */
    readonly base: (budget: Budget) => Effect.Effect<string, TargetError>;
    /** Makes the routing in force the scenarios'. */
    readonly routing: (
      budget: Budget,
    ) => Effect.Effect<RoutingState, TargetError>;
  }
>()("acme/application/Target") {
  static readonly layer = Layer.effect(
    Target,
    Effect.gen(function* () {
      const service = yield* Service;
      const settings = yield* Settings;
      const kept = yield* Ref.make<Kept>({ base: null, routingAt: null });

      const address = service.address.pipe(
        Effect.catch((error) =>
          settings.apiKey === null
            ? Effect.succeed(
                settings.environmentId === localEnvironment
                  ? "local"
                  : settings.environmentId,
              )
            : Effect.fail(error),
        ),
      );

      const base = Effect.fn("Target.base")(function* (budget: Budget) {
        const now = yield* Clock.currentTimeMillis;
        const known = (yield* Ref.get(kept)).base;
        if (known !== null && now - known.at < keptMillis) {
          return known.value;
        }
        // Two lookups, made only if the budget has both, and each paid for
        // as it starts: the second is not made, nor counted, when the
        // first fails.
        if ((yield* budget.left) < 2) {
          return known !== null
            ? known.value
            : yield* new TargetError({
                message:
                  "Acme's fetch budget ran out before it could learn where to send.",
              });
        }
        const paid = <A, E>(lookup: Effect.Effect<A, E>) =>
          Effect.andThen(budget.take, lookup);
        const found = yield* Effect.all([
          paid(service.ingestOrigin),
          paid(address),
        ]).pipe(
          Effect.map(
            ([origin, at]) => `${origin.replace(/\/+$/, "")}/in/${at}`,
          ),
          Effect.result,
        );
        if (found._tag === "Success") {
          yield* Ref.update(kept, (current) => ({
            ...current,
            base: { value: found.success, at: now },
          }));
          return found.success;
        }
        yield* Effect.logWarning(
          "could not learn where to send",
          found.failure,
        );
        return known !== null
          ? known.value
          : yield* new TargetError({
              message: `Acme could not learn where to send from the service's API: ${found.failure.message}`,
            });
      });

      const routing = Effect.fn("Target.routing")(function* (budget: Budget) {
        const now = yield* Clock.currentTimeMillis;
        const confirmedAt = (yield* Ref.get(kept)).routingAt;
        if (confirmedAt !== null && now - confirmedAt < keptMillis) {
          return "confirmed" as const;
        }
        const wanted = Routing.desired(yield* Scenarios, settings.origin);
        const spent = new TargetError({
          message:
            "Acme's fetch budget ran out before it could confirm its routing.",
        });
        if (!(yield* budget.take)) {
          return yield* spent;
        }
        const applied = yield* service.routing.pipe(Effect.result);
        if (applied._tag === "Failure") {
          yield* Effect.logWarning(
            "could not read the routing in force",
            applied.failure,
          );
          return yield* new TargetError({
            message: `Acme could not read its routing from the service's API: ${applied.failure.message}`,
          });
        }
        let state: RoutingState = "unchanged";
        if (!Routing.same(applied.success, wanted)) {
          if (!(yield* budget.take)) {
            return yield* spent;
          }
          const put = yield* service.applyRouting(wanted).pipe(Effect.result);
          if (put._tag === "Failure") {
            yield* Effect.logWarning(
              "could not apply the routing",
              put.failure,
            );
            return yield* new TargetError({
              message: `Acme could not apply its routing through the service's API: ${put.failure.message}`,
            });
          }
          state = "applied";
        }
        yield* Ref.update(kept, (current) => ({ ...current, routingAt: now }));
        return state;
      });

      return Target.of({ base, routing });
    }),
  );
}
