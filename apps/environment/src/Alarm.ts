/**
 * The object's one alarm, kept for its four askers: the sweep, through
 * the delivery context's `Wakeup`, usage, through `UsageWakeup`, alerts,
 * through `AlertsWakeup`, and retention, through `RetentionWakeup`. This is
 * the only code that calls `setAlarm`, `getAlarm` or `deleteAlarm`
 * (AGENTS.md, "An object has one alarm"): a second caller would move the
 * other's wake-up. The rules, which time the alarm is set to and who runs
 * when it fires, are `AlarmTimes.ts`; this keeps them.
 *
 * Each asker's time is kept in the object's storage under a key of its
 * own, so it outlives the instance, and in this instance's memory, with
 * the alarm's time as last set or read. The memory is what keeps asking
 * cheap: metering asks after every webhook, and an ask that changes
 * nothing (a time already as early) touches no storage at all. Only an
 * ask that moves a time writes one key and sets the alarm.
 *
 * When the instance is evicted the memory goes, and the next one reads the
 * keys and the alarm again the first time anything asks. An instance that
 * starts asks for each (`Sweep.schedule`, `Metering.schedule`,
 * `Alerts.schedule`, `Pruning.schedule`), so a time
 * that was never written, because an instance stopped between storing
 * something and asking, is asked for again then.
 *
 * Nothing here takes a lock: an object runs one event at a time while a
 * storage call is waited on (Cloudflare's input gate), and every read and
 * write here is one of those.
 */
import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy";
import { type Context, DateTime, Effect } from "effect";
import * as AlarmTimes from "./AlarmTimes.ts";

/** The storage key each asker's time is kept under. */
const keys = {
  sweep: "durablehooks.wakeup.sweep",
  usage: "durablehooks.wakeup.usage",
  alerts: "durablehooks.wakeup.alerts",
  retention: "durablehooks.wakeup.retention",
} as const satisfies Record<AlarmTimes.Asker, string>;

/** What this instance knows; `undefined` until it is first read. */
interface Known {
  times: AlarmTimes.Times;
  /** The alarm as last set or read: `null` when none is. */
  alarm: number | null;
}

export const make = (
  storage: Cloudflare.DurableObjectState["Service"]["storage"],
  runtime: Context.Context<RuntimeContext>,
) => {
  let known: Known | undefined;

  /** What storage holds, read once per instance. */
  const load = Effect.gen(function* () {
    if (known !== undefined) {
      return known;
    }
    const stored = yield* storage.get<number>([
      keys.sweep,
      keys.usage,
      keys.alerts,
      keys.retention,
    ]);
    const alarm = yield* storage.getAlarm();
    known = {
      times: {
        sweep: stored.get(keys.sweep) ?? null,
        usage: stored.get(keys.usage) ?? null,
        alerts: stored.get(keys.alerts) ?? null,
        retention: stored.get(keys.retention) ?? null,
      },
      alarm,
    };
    return known;
  });

  /**
   * Sets the alarm to what the askers' times say, if it is not already, or
   * with `force` whatever this instance last knew of it.
   */
  const sync = (state: Known, force = false) =>
    Effect.gen(function* () {
      const at = AlarmTimes.alarmAt(state.times);
      if (at === state.alarm && !force) {
        return;
      }
      if (at === null) {
        yield* storage.deleteAlarm();
      } else {
        yield* storage.setAlarm(at);
      }
      state.alarm = at;
    });

  /** Stores the askers' times that changed, then sets the alarm. */
  const store = (state: Known, next: AlarmTimes.Times) =>
    Effect.gen(function* () {
      for (const asker of AlarmTimes.askers) {
        if (next[asker] === state.times[asker]) {
          continue;
        }
        const time = next[asker];
        if (time === null) {
          yield* storage.delete(keys[asker]);
        } else {
          yield* storage.put(keys[asker], time);
        }
      }
      state.times = next;
    });

  const noLaterThan = (asker: AlarmTimes.Asker) => (time: DateTime.Utc) =>
    Effect.gen(function* () {
      const state = yield* load;
      const next = AlarmTimes.ask(
        state.times,
        asker,
        DateTime.toEpochMillis(time),
      );
      if (next !== null) {
        yield* store(state, next);
      }
      // Even when the time is unchanged: an instance that has just read
      // the times may find the alarm does not agree with them.
      yield* sync(state);
    }).pipe(Effect.provideContext(runtime));

  const cancel = (asker: AlarmTimes.Asker) =>
    Effect.gen(function* () {
      const state = yield* load;
      const next = AlarmTimes.cancel(state.times, asker);
      if (next !== null) {
        yield* store(state, next);
      }
      yield* sync(state);
    }).pipe(Effect.provideContext(runtime));

  return {
    /** The sweep's wake-up: the delivery context's `Wakeup`. */
    sweep: {
      noLaterThan: noLaterThan("sweep"),
      cancel: cancel("sweep"),
    },
    /** Usage's wake-up: the usage context's `UsageWakeup`. */
    usage: {
      noLaterThan: noLaterThan("usage"),
    },
    /** Alerts' wake-up: the alerts context's `AlertsWakeup`. */
    alerts: {
      noLaterThan: noLaterThan("alerts"),
    },
    /** Retention's wake-up: the delivery context's `RetentionWakeup`. */
    retention: {
      noLaterThan: noLaterThan("retention"),
    },

    /**
     * Runs the alarm's handlers: `sweep` every time, `report` only if
     * usage's own time has come, `alerts` and `retention` only if theirs
     * has. Each one's time is cleared before it
     * runs, and each asks again for what it still needs; then the alarm is
     * set to what they asked for. A sweep that fails fails the alarm, so
     * Cloudflare runs it again; the alarm is then left as Cloudflare has
     * it, and read again before it is next set.
     */
    fired: <A, E, R>(handlers: {
      readonly sweep: Effect.Effect<A, E, R>;
      readonly report: Effect.Effect<void, never, R>;
      readonly alerts: Effect.Effect<void, never, R>;
      readonly retention: Effect.Effect<void, never, R>;
    }): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const state = yield* load.pipe(Effect.provideContext(runtime));
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const { usage, alerts, retention, next } = AlarmTimes.fire(
          state.times,
          now,
        );
        yield* store(state, next).pipe(Effect.provideContext(runtime));
        const swept = yield* Effect.exit(handlers.sweep);
        if (usage) {
          yield* handlers.report;
        }
        if (alerts) {
          yield* handlers.alerts;
        }
        if (retention) {
          yield* handlers.retention;
        }
        if (swept._tag === "Failure") {
          known = undefined;
          return yield* swept;
        }
        // Written whatever this instance thought the alarm was: the one
        // that fired is spent, and an instance that started for it may
        // have set it again before the handlers ran.
        yield* sync(state, true).pipe(Effect.provideContext(runtime));
        return swept.value;
      }),

    /**
     * Takes the alarm back and forgets every time: for an object being
     * emptied, whose storage the times go with.
     */
    clear: Effect.gen(function* () {
      yield* storage.deleteAlarm();
      yield* storage.delete([
        keys.sweep,
        keys.usage,
        keys.alerts,
        keys.retention,
      ]);
      known = { times: AlarmTimes.none, alarm: null };
    }).pipe(Effect.provideContext(runtime)),
  };
};

/** The alarm, as `make` gives it. */
export type Alarm = ReturnType<typeof make>;
