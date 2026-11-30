/**
 * The rules of the object's one alarm, which two askers share: the sweep
 * (the delivery context's `Wakeup`) and usage (`UsageWakeup`). Pure, with
 * no storage and no runtime, so `Alarm.ts`, which keeps them, is wiring.
 *
 * Each asker has its own time, or none. The alarm is set to the earlier
 * of the two, and to nothing when neither asks. An asker that asks for a
 * time only ever moves its own earlier, and one that takes its wake-up
 * back clears only its own: a paused environment's sweep asks for nothing,
 * while its unsettled hours still ask to be reported.
 *
 * Times are milliseconds since the epoch, as the alarm and storage hold
 * them.
 */

/** Who asks to be woken. */
export type Asker = "sweep" | "usage";

/** Each asker's time, or `null` when it asks for nothing. */
export interface Times {
  readonly sweep: number | null;
  readonly usage: number | null;
}

/** Nobody asks. */
export const none: Times = { sweep: null, usage: null };

/** When the alarm should fire: the earliest time asked for, or never. */
export const alarmAt = (times: Times): number | null =>
  times.sweep === null
    ? times.usage
    : times.usage === null
      ? times.sweep
      : Math.min(times.sweep, times.usage);

/**
 * The times once `asker` asks to be woken no later than `at`, or `null`
 * when that changes nothing: its own time is already as early.
 */
export const ask = (times: Times, asker: Asker, at: number): Times | null => {
  const current = times[asker];
  return current !== null && current <= at ? null : { ...times, [asker]: at };
};

/**
 * The times once `asker` takes its wake-up back, or `null` when it had
 * none. The other asker's is kept.
 */
export const cancel = (times: Times, asker: Asker): Times | null =>
  times[asker] === null ? null : { ...times, [asker]: null };

/**
 * What runs when the alarm fires at `now`. The sweep runs every time, as
 * it always has: what it reads decides whether anything is due, and it
 * asks again for what it still needs. Usage reports only once its own
 * time has come, so an environment busy with retries does not report on
 * every sweep: the flush interval is a promise about what reporting costs.
 * `next` is the times with each one that runs cleared, before it runs.
 */
export const fire = (
  times: Times,
  now: number,
): { readonly usage: boolean; readonly next: Times } => {
  const usage = times.usage !== null && times.usage <= now;
  return {
    usage,
    next: { sweep: null, usage: usage ? null : times.usage },
  };
};
