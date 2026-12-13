/** One fixed expiry, independent of activity. Serialise the quota check
 * through the write, and commit each capture and count in a single put.
 * Separate keys keep every value below the storage limit. */
import type { ObjectStorage } from "./ObjectStorage.ts";
import {
  Capture,
  lifetimeSeconds,
  maxRequests,
} from "@durablehooks/api/GuestInbox";
import * as Alarm from "./Alarm.ts";
import type { AlarmStore } from "./AlarmStore.ts";
import { Clock, Effect, Schema, Semaphore } from "effect";

const State = Schema.Struct({ expires: Schema.Number, count: Schema.Number });
export const make = (
  storage: Pick<
    ObjectStorage["Service"],
    "get" | "getMany" | "put" | "putAll" | "deleteAll"
  >,
  timer: Pick<AlarmStore["Service"], "set">,
) =>
  Effect.gen(function* () {
    const alarm = Alarm.expiry(timer);
    const lock = yield* Semaphore.make(1);
    const serial = lock.withPermits(1);
    const active = Effect.gen(function* () {
      const raw = yield* storage.get("inbox");
      if (raw === undefined) return null;
      const state = yield* Schema.decodeUnknownEffect(State)(raw).pipe(
        Effect.orDie,
      );
      return state.expires > (yield* Clock.currentTimeMillis) ? state : null;
    });
    return {
      create: () =>
        serial(
          Effect.gen(function* () {
            const expires =
              (yield* Clock.currentTimeMillis) + lifetimeSeconds * 1000;
            yield* alarm.schedule(expires);
            yield* storage.put("inbox", { expires, count: 0 });
            return expires;
          }),
        ),
      inspect: () =>
        serial(
          Effect.gen(function* () {
            const state = yield* active;
            if (!state) return null;
            const keys = Array.from({ length: state.count }, (_, i) =>
              String(state.count - i),
            );
            const rows = keys.length
              ? yield* storage.getMany(keys)
              : new Map<string, unknown>();
            const requests = yield* Effect.forEach(keys, (key) =>
              Schema.decodeUnknownEffect(Capture)(rows.get(key)).pipe(
                Effect.orDie,
              ),
            );
            return { expires: state.expires, requests };
          }),
        ),
      capture: (contentType: string, body: string) =>
        serial(
          Effect.gen(function* () {
            const state = yield* active;
            if (!state) return 404;
            if (state.count >= maxRequests) return 429;
            const count = state.count + 1;
            const at = yield* Clock.currentTimeMillis;
            yield* storage.putAll({
              inbox: { ...state, count },
              [String(count)]: { at, contentType, body },
            });
            return 200;
          }),
        ),
      alarm: () =>
        serial(
          alarm.fired(
            Effect.map(active, (state) => state?.expires ?? null),
            storage.deleteAll,
          ),
        ),
    };
  });
