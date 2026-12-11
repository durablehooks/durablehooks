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
 * **The storage ceiling.** Whatever the retention, and with none, a run
 * also prunes the oldest requests none of whose deliveries is pending, a
 * batch at a time, while the database is past `Retention.ceilingBytes`
 * (`DatabaseSize`), and runs again soon only while that makes it smaller
 * (`Retention.shrinking`). `checkSize`, after every webhook, asks for a run
 * at once whenever the database is past it, so pruning keeps pace with
 * what arrives (docs/billing.md, "The storage ceiling").
 *
 * Nothing is written to the change log for what is pruned (it would be a
 * row written to delete rows), so watchers are not told: what goes is the
 * oldest, at the end of any list, and a screen that shows it reads again
 * within its safety interval.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import * as Retention from "../domain/Retention.ts";
import { DatabaseSize } from "./DatabaseSize.ts";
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
     * Prunes up to `Retention.batchSize` requests that have aged out, and
     * as many again of the oldest settled while the database is past the
     * ceiling, then asks to be woken for what is left: soon after a whole
     * batch, else when the next request ages out (no sooner than
     * `Retention.atMostEvery`), and never when nothing is left.
     */
    readonly run: Effect.Effect<Pruned, PersistenceError>;

    /**
     * Asks to be woken for what is stored: at once if something has aged
     * out already, else as `run` would. The host calls this when it starts,
     * and again when it is told other limits (`Limiting.tell`).
     */
    readonly schedule: Effect.Effect<void, PersistenceError>;

    /**
     * Asks for a run at once if the database is past the ceiling. After
     * every webhook, so cheap (the size is to hand), and never failing.
     */
    readonly checkSize: Effect.Effect<void>;
  }
>()("@durablehooks/delivery/application/Pruning") {
  /** Pruning, with the storage ceiling at `options.ceilingBytes`. */
  static readonly layerWith = (options: { readonly ceilingBytes: number }) =>
    Layer.effect(
      Pruning,
      Effect.gen(function* () {
        const repository = yield* RequestRepository;
        const policy = yield* RetentionPolicy;
        const wakeup = yield* RetentionWakeup;
        const size = yield* DatabaseSize;
        const over = (bytes: number | null) =>
          Retention.overCeiling(bytes, options.ceilingBytes);

        /** Asks for a wake-up at `at`, if there is anything to wake for. */
        const ask = (at: DateTime.Utc | null) =>
          at === null ? Effect.void : wakeup.noLaterThan(at);

        const none = { requests: 0, deliveries: 0 };

        const run = Effect.gen(function* () {
          const keep = yield* policy.keep;
          const before = yield* size.bytes;
          const overBefore = over(before);
          if (Option.isNone(keep) && !overBefore) {
            return nothing;
          }
          const now = yield* DateTime.now;
          const byAge = Option.isSome(keep)
            ? yield* repository.prune(
                Retention.cutoffs(keep.value, now),
                Retention.batchSize,
              )
            : none;
          // What age deleted may have brought it under the ceiling: read
          // again, so nothing fresh is deleted for a size no longer there.
          const sizeNow =
            overBefore && byAge.requests > 0 ? yield* size.bytes : before;
          // Past the ceiling, the oldest settled requests, whatever their
          // age: everything received by now has "aged out" of a retention
          // of nothing, and the same query finds the oldest first.
          const bySize = over(sizeNow)
            ? yield* repository.prune(
                Retention.cutoffs(Duration.zero, now),
                Retention.batchSize,
              )
            : none;
          const after = bySize.requests > 0 ? yield* size.bytes : sizeNow;
          const full =
            byAge.requests >= Retention.batchSize ||
            Retention.shrinking({
              before,
              after,
              ceiling: options.ceilingBytes,
              full: bySize.requests >= Retention.batchSize,
            });
          let nextRunAt: DateTime.Utc | null;
          if (Option.isSome(keep)) {
            const left = full
              ? { waiting: false, oldest: null, oldestHeld: null }
              : yield* repository.remaining(Retention.cutoffs(keep.value, now));
            nextRunAt = Retention.nextRun(now, keep.value, { ...left, full });
          } else {
            nextRunAt = full
              ? DateTime.addDuration(now, Retention.again)
              : null;
          }
          yield* ask(nextRunAt);
          const pruned = {
            requests: byAge.requests + bySize.requests,
            deliveries: byAge.deliveries + bySize.deliveries,
          };
          yield* Effect.annotateCurrentSpan({
            "durablehooks.retention.requests": pruned.requests,
            "durablehooks.retention.deliveries": pruned.deliveries,
            "durablehooks.retention.over_ceiling": overBefore,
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

        const checkSize = Effect.gen(function* () {
          if (over(yield* size.bytes)) {
            yield* wakeup.noLaterThan(yield* DateTime.now);
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("pruning for size not asked for", cause),
          ),
          Effect.withSpan("Pruning.checkSize"),
        );

        return Pruning.of({ run, schedule, checkSize });
      }),
    );

  /** Pruning, with the storage ceiling at 8 GB. */
  static readonly layer = Pruning.layerWith({
    ceilingBytes: Retention.ceilingBytes,
  });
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
): Effect.Effect<void, PersistenceError> =>
  Effect.flatMap(policy.keep, (keep) =>
    Option.isNone(keep)
      ? Effect.void
      : wakeup.noLaterThan(
          Retention.dueAt(request.receivedAt, keep.value, request.held),
        ),
  );
