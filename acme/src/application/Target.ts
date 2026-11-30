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
 * the isolate, so most ticks spend no fetch on either; a tick that cannot
 * confirm the routing sends nothing, as its events would be judged against
 * routing that may not be there.
 */
import { Clock, Context, Effect, Layer, Option, Ref } from "effect";
import * as Routing from "../domain/Routing.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import { Service } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** How long an answer about where to send, or the routing, is kept. */
const keptMillis = 10 * 60_000;

/** The default environment of a local stack, addressed as `local`. */
const localEnvironment = "env_00000000000000000000000000";

/** What became of the routing on a tick. */
export type RoutingState = "confirmed" | "unchanged" | "applied" | "unknown";

interface Kept {
  readonly base: { readonly value: string; readonly at: number } | null;
  readonly routingAt: number | null;
}

export class Target extends Context.Service<
  Target,
  {
    /** `<ingest origin>/in/<address>`, or none if it could not be learnt. */
    readonly base: (budget: Budget) => Effect.Effect<Option.Option<string>>;
    /** Makes the routing in force the scenarios', if it can be. */
    readonly routing: (budget: Budget) => Effect.Effect<RoutingState>;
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
          return Option.some(known.value);
        }
        // Two lookups, made only if the budget has both, and each paid for
        // as it starts: the second is not made, nor counted, when the
        // first fails.
        if ((yield* budget.left) < 2) {
          return Option.fromNullishOr(known?.value);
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
          Effect.option,
        );
        if (Option.isSome(found)) {
          yield* Ref.update(kept, (current) => ({
            ...current,
            base: { value: found.value, at: now },
          }));
          return found;
        }
        yield* Effect.logWarning("could not learn where to send");
        return Option.fromNullishOr(known?.value);
      });

      const routing = Effect.fn("Target.routing")(function* (budget: Budget) {
        const now = yield* Clock.currentTimeMillis;
        const confirmedAt = (yield* Ref.get(kept)).routingAt;
        if (confirmedAt !== null && now - confirmedAt < keptMillis) {
          return "confirmed" as const;
        }
        const wanted = Routing.desired(yield* Scenarios, settings.origin);
        if (!(yield* budget.take)) {
          return "unknown" as const;
        }
        const applied = yield* service.routing.pipe(Effect.option);
        if (Option.isNone(applied)) {
          yield* Effect.logWarning("could not read the routing in force");
          return "unknown" as const;
        }
        let state: RoutingState = "unchanged";
        if (!Routing.same(applied.value, wanted)) {
          if (!(yield* budget.take)) {
            return "unknown" as const;
          }
          const put = yield* service.applyRouting(wanted).pipe(Effect.option);
          if (Option.isNone(put)) {
            yield* Effect.logWarning("could not apply the routing");
            return "unknown" as const;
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
