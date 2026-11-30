/**
 * The use cases that pause an environment and resume it.
 *
 * A paused environment accepts no webhook (`Requests.receive`), hands
 * nothing out (`Deliveries.claim` and `take`), sweeps nothing (`Sweep`)
 * and tells nobody of a replay (`Announce`), while what it holds can still
 * be read. Each of those reads the pause from `PauseRepository` itself;
 * this service only sets and ends it, and on resuming sends on what waited.
 * Why an environment is paused is not this context's concern: whoever
 * hosts it decides.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { DeliveryResumed } from "../domain/DeliveryEvent.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { Sweep } from "./Sweep.ts";
import { Wakeup } from "./Wakeup.ts";

export class Pauses extends Context.Service<
  Pauses,
  {
    /**
     * Pauses the environment, unless it is paused already, and answers
     * since when it is paused. Whatever wake-up was set is taken back.
     */
    readonly pause: Effect.Effect<DateTime.Utc, PersistenceError>;

    /**
     * Ends a pause, and asks to be woken for whatever fell due during it,
     * so it goes out. A machine's deliveries are ready again from now, and
     * the machine listening is nudged at once if one is waiting for it.
     * Resuming an environment that is not paused only nudges and asks to
     * be woken, which is harmless.
     */
    readonly resume: Effect.Effect<void, PersistenceError>;

    /** Since when the environment is paused, or `None`. */
    readonly pausedSince: Effect.Effect<
      Option.Option<DateTime.Utc>,
      PersistenceError
    >;
  }
>()("@durablehooks/delivery/application/Pauses") {
  static readonly layer = Layer.effect(
    Pauses,
    Effect.gen(function* () {
      const pauses = yield* PauseRepository;
      const deliveries = yield* DeliveryRepository;
      const listeners = yield* Listeners;
      const wakeup = yield* Wakeup;
      const sweep = yield* Sweep;

      const pause = Effect.gen(function* () {
        const since = yield* pauses.pause(yield* DateTime.now);
        yield* wakeup.cancel;
        return since;
      }).pipe(Effect.withSpan("Pauses.pause"));

      const resume = Effect.gen(function* () {
        const now = yield* DateTime.now;
        // No machine could take its deliveries while paused, so their hour
        // starts again now: a pause longer than it does not fail them all
        // the moment it ends. One a machine still holds is left to it. This
        // comes before the pause ends, so a resume that fails here is put
        // right by resuming again.
        if (Option.isSome(yield* pauses.pausedSince)) {
          const owed = (yield* deliveries.pendingForMachine).filter(
            (delivery) => delivery.isClaimable(now),
          );
          if (owed.length > 0) {
            yield* deliveries.save(
              owed.map((delivery) => delivery.resumed(now)),
              owed.map((delivery) => DeliveryResumed.of(delivery, now)),
            );
          }
        }
        yield* pauses.resume;
        // A machine that asked while paused was told there was nothing, and
        // waits to be nudged: tell it now, rather than when the sweep next
        // comes round to its deliveries.
        if (Option.isSome(yield* deliveries.oldestForMachine(now))) {
          yield* listeners.nudge;
        }
        // What fell due while paused is due now, so this wakes at once.
        yield* sweep.schedule;
      }).pipe(Effect.withSpan("Pauses.resume"));

      return Pauses.of({
        pause,
        resume,
        pausedSince: pauses.pausedSince,
      });
    }),
  );
}
