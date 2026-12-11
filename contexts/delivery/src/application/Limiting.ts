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
 * waiting for a wake-up asked for under the longer one. A save whose
 * pruning could not be asked for is asked again by the next telling, the
 * same, another or a stale one, rather than taken as done.
 *
 * Limits come with when they were decided (the moment the meter read
 * what the workspace used), and two settles may arrive out of that order:
 * limits decided before the newest this instance was told are passed over,
 * so an older read never undoes a newer one. A new period's limits are
 * decided later, so they are never passed over. Only this instance
 * remembers the newest: two settles of one environment are answered by
 * the one instance alive while both are under way.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Ref } from "effect";
import type { Limits } from "../domain/Limits.ts";
import { LimitsRepository } from "./LimitsRepository.ts";
import { Pruning } from "./Pruning.ts";

export class Limiting extends Context.Service<
  Limiting,
  {
    /**
     * Keeps these limits, decided at `decidedAt`, in place of any, and
     * acts on them from now; unless limits decided later were told first.
     */
    readonly tell: (
      limits: Limits,
      decidedAt: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;

    /** The limits last told, or `Limits.none`. */
    readonly current: Effect.Effect<Limits, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Limiting") {
  static readonly layer = Layer.effect(
    Limiting,
    Effect.gen(function* () {
      const repository = yield* LimitsRepository;
      const pruning = yield* Pruning;
      /** When the newest limits told to this instance were decided. */
      const newest = yield* Ref.make<DateTime.Utc | null>(null);
      /** Limits were saved and pruning has not yet been asked to look. */
      const unscheduled = yield* Ref.make(false);

      const tell = Effect.fn("Limiting.tell")(function* (
        limits: Limits,
        decidedAt: DateTime.Utc,
      ) {
        const seen = yield* Ref.get(newest);
        if (seen !== null && DateTime.isLessThan(decidedAt, seen)) {
          yield* Effect.annotateCurrentSpan("durablehooks.limits.stale", true);
        } else {
          yield* Ref.set(newest, decidedAt);
          const current = yield* repository.current;
          if (!current.sameAs(limits)) {
            yield* repository.save(limits);
            yield* Ref.set(unscheduled, true);
          }
        }
        // Asked even of a stale telling: its settle confirms the hours all
        // the same, and the newer save's pruning would otherwise wait.
        if (yield* Ref.get(unscheduled)) {
          yield* pruning.schedule;
          yield* Ref.set(unscheduled, false);
        }
      });

      return Limiting.of({ tell, current: repository.current });
    }),
  );
}
