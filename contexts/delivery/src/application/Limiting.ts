/**
 * The use case that keeps the limits an environment is told
 * (docs/billing.md, "Where it is decided"): its host tells them with
 * every settle of its usage, and they are acted on where they matter,
 * `Requests.receive` refusing by the intake and `Pruning` keeping history
 * as long as `RetentionPolicy` says, which reads them.
 *
 * Told the same as it keeps, it writes nothing: an environment is told
 * after every report. Told otherwise, it keeps the new ones and asks
 * pruning to look again at once, so a shorter history is pruned without
 * waiting for a wake-up asked for under the longer one.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer } from "effect";
import type { Limits } from "../domain/Limits.ts";
import { LimitsRepository } from "./LimitsRepository.ts";
import { Pruning } from "./Pruning.ts";

export class Limiting extends Context.Service<
  Limiting,
  {
    /** Keeps these limits, in place of any, and acts on them from now. */
    readonly tell: (limits: Limits) => Effect.Effect<void, PersistenceError>;

    /** The limits last told, or `Limits.none`. */
    readonly current: Effect.Effect<Limits, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Limiting") {
  static readonly layer = Layer.effect(
    Limiting,
    Effect.gen(function* () {
      const repository = yield* LimitsRepository;
      const pruning = yield* Pruning;

      const tell = Effect.fn("Limiting.tell")(function* (limits: Limits) {
        const current = yield* repository.current;
        if (current.sameAs(limits)) {
          return;
        }
        yield* repository.save(limits);
        yield* pruning.schedule;
      });

      return Limiting.of({ tell, current: repository.current });
    }),
  );
}
