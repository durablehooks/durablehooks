/**
 * The use case that keeps the limits an environment is told
 * (docs/billing.md, "Where it is decided"): its host tells them with
 * every settle of its usage, and they are acted on where they matter,
 * `Requests.receive` refusing by the intake and `Pruning` keeping history
 * as long as `RetentionPolicy` says, which reads them.
 *
 * Keep the decision with the limits across eviction. Within one plan revision
 * and period, usage only increases. A stale snapshot therefore cannot clear
 * a refusal, even if the read began later. A new revision can release it.
 * Only changes to the limits ask pruning to run again.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Ref } from "effect";
import { Intake, Limits } from "../domain/Limits.ts";
import { type Decision, LimitsRepository } from "./LimitsRepository.ts";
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
      scope?: Omit<Decision, "at">,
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
      /** Limits were saved and pruning has not yet been asked to look. */
      const unscheduled = yield* Ref.make(false);

      const tell = Effect.fn("Limiting.tell")(function* (
        incoming: Limits,
        decidedAt: DateTime.Utc,
        scope: Omit<Decision, "at"> = {},
      ) {
        const prior = yield* repository.decision;
        const current = yield* repository.current;
        const next: Decision = {
          ...scope,
          at: DateTime.toEpochMillis(decidedAt),
        };
        const order =
          prior === null
            ? 1
            : next.revision !== undefined && prior.revision !== undefined
              ? next.revision - prior.revision ||
                (next.periodStart ?? 0) - (prior.periodStart ?? 0)
              : next.at - prior.at;
        if (order < 0) {
          yield* Effect.annotateCurrentSpan("durablehooks.limits.stale", true);
        } else {
          const merge =
            order === 0 && next.revision !== undefined && prior !== null;
          const limits = merge
            ? new Limits({
                historyDays:
                  next.at < prior.at
                    ? current.historyDays
                    : incoming.historyDays,
                intake: new Intake({
                  refuseUntil:
                    incoming.intake.refuseUntil ?? current.intake.refuseUntil,
                  refuseHeldUntil:
                    incoming.intake.refuseHeldUntil ??
                    current.intake.refuseHeldUntil,
                }),
              })
            : incoming;
          const changed = !current.sameAs(limits);
          if (changed || !prior || order > 0 || next.at > prior.at) {
            yield* repository.save(
              limits,
              merge && next.at < prior.at ? prior : next,
            );
            if (changed) yield* Ref.set(unscheduled, true);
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
