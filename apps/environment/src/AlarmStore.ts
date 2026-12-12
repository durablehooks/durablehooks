/**
 * The object's one alarm, as the runtime keeps it: when it is set to fire,
 * in epoch milliseconds, or `null`. `Alarm.ts` is the only code that takes
 * this port (docs/pitfalls.md, "An object has one alarm"), and keeps it for the
 * object's four askers; `EnvironmentLive.ts` fills it from Durable Object
 * storage's `getAlarm`, `setAlarm` and `deleteAlarm`, and a test from a
 * stand-in it can fire by hand.
 */
import { Context, type Effect } from "effect";

export class AlarmStore extends Context.Service<
  AlarmStore,
  {
    readonly get: Effect.Effect<number | null>;
    readonly set: (at: number) => Effect.Effect<void>;
    readonly delete: Effect.Effect<void>;
  }
>()("@durablehooks/environment/AlarmStore") {}
