/**
 * The use case that forgets what an environment keeps no longer: on the
 * wake-up retention asked for (`RetentionWakeup`), it prunes the oldest
 * requests that have aged out, a batch at a time, and asks to be woken
 * when the next ages out (docs/definition.md, "Retention"; the rules are
 * `Retention.ts`).
 *
 * How long is `RetentionPolicy`'s. When it answers nothing, nothing here
 * reads, writes or asks: a deployment that sets no retention pays nothing
 * for it. A paused environment is pruned all the same: a pause stops
 * sending, not forgetting.
 *
 * Whatever stores a request that will one day age out asks for a wake-up
 * for it (`Requests.receive`, through `wakeFor`), so an environment that
 * had nothing to prune is woken when its first request ages out, and an
 * instance asks again when it starts (`schedule`), in case one stopped
 * between storing and asking. Nothing about a delivery asks: a request
 * that has aged out and waits on a pending delivery is looked at again by
 * the next run, which asks for no later than `Retention.atMostEvery`.
 *
 * Nothing is written to the change log for what is pruned (it would be a
 * row written to delete rows), so watchers are not told: what goes is the
 * oldest, at least a day old, at the end of any list, and a screen that
 * shows it reads again within its safety interval.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import * as Retention from "../domain/Retention.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { RetentionPolicy } from "./RetentionPolicy.ts";
import { RetentionWakeup } from "./RetentionWakeup.ts";

/** What one run pruned, and when it asked to be woken next. */
export class Pruned extends Schema.Class<Pruned>(
  "@durablehooks/delivery/Pruned",
)({
  requests: Schema.Int,
  deliveries: Schema.Int,
  nextRunAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

const nothing = new Pruned({ requests: 0, deliveries: 0, nextRunAt: null });

export class Pruning extends Context.Service<
  Pruning,
  {
    /**
     * Prunes up to `Retention.batchSize` requests that have aged out, then
     * asks to be woken for what is left: soon after a whole batch, else
     * when the next request ages out (no sooner than
     * `Retention.atMostEvery`), and never when nothing is left.
     */
    readonly run: Effect.Effect<Pruned, PersistenceError>;

    /**
     * Asks to be woken for what is stored: at once if something has aged
     * out already, else as `run` would. The host calls this when it starts.
     */
    readonly schedule: Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Pruning") {
  static readonly layer = Layer.effect(
    Pruning,
    Effect.gen(function* () {
      const repository = yield* RequestRepository;
      const policy = yield* RetentionPolicy;
      const wakeup = yield* RetentionWakeup;

      /** Asks for a wake-up at `at`, if there is anything to wake for. */
      const ask = (at: DateTime.Utc | null) =>
        at === null ? Effect.void : wakeup.noLaterThan(at);

      const run = Effect.gen(function* () {
        const keep = yield* policy.keep;
        if (Option.isNone(keep)) {
          return nothing;
        }
        const now = yield* DateTime.now;
        const cutoffs = Retention.cutoffs(keep.value, now);
        const pruned = yield* repository.prune(cutoffs, Retention.batchSize);
        const full = pruned.requests >= Retention.batchSize;
        const left = full
          ? { waiting: false, oldest: null, oldestHeld: null }
          : yield* repository.remaining(cutoffs);
        const nextRunAt = Retention.nextRun(now, keep.value, { ...left, full });
        yield* ask(nextRunAt);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.retention.requests": pruned.requests,
          "durablehooks.retention.deliveries": pruned.deliveries,
        });
        return new Pruned({ ...pruned, nextRunAt });
      }).pipe(Effect.withSpan("Pruning.run"));

      const schedule = Effect.gen(function* () {
        const keep = yield* policy.keep;
        if (Option.isNone(keep)) {
          return;
        }
        const now = yield* DateTime.now;
        const left = yield* repository.remaining(
          Retention.cutoffs(keep.value, now),
        );
        // Something aged out while no instance was there to prune it: at
        // once. A start prunes one batch at most, and what is left after it
        // is paced as after any run.
        yield* ask(
          left.prunable
            ? now
            : Retention.nextRun(now, keep.value, { ...left, full: false }),
        );
      }).pipe(Effect.withSpan("Pruning.schedule"));

      return Pruning.of({ run, schedule });
    }),
  );
}

/**
 * Asks for pruning's wake-up for a request just stored, received at
 * `receivedAt`: when it ages out. Cheap, as it follows every webhook: the
 * wake-up is nearly always set earlier already, for an older request, and
 * then nothing is touched. Nothing with no retention.
 */
export const wakeFor = (
  policy: RetentionPolicy["Service"],
  wakeup: RetentionWakeup["Service"],
  request: { readonly receivedAt: DateTime.Utc; readonly held: boolean },
): Effect.Effect<void> =>
  Effect.flatMap(policy.keep, (keep) =>
    Option.isNone(keep)
      ? Effect.void
      : wakeup.noLaterThan(
          Retention.dueAt(request.receivedAt, keep.value, request.held),
        ),
  );
