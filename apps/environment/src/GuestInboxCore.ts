/** One fixed expiry, independent of activity. Serialise the quota check
 * through the write, and commit each capture and count in a single put.
 * Separate keys keep every value below the storage limit. */
import { Saved } from "@durablehooks/api/Sandbox";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { ObjectStorage } from "./ObjectStorage.ts";
import {
  Capture,
  lifetimeSeconds,
  maxRequests,
} from "@durablehooks/api/GuestInbox";
import * as Alarm from "./Alarm.ts";
import type { AlarmStore } from "./AlarmStore.ts";
import { Clock, Effect, Schema, Semaphore } from "effect";

const Pairing = Schema.Struct({
  hash: Schema.String,
  sealed: Schema.String,
  until: Schema.Number,
});
const State = Schema.Struct({ expires: Schema.Number, count: Schema.Number });
export const make = (
  storage: Pick<
    ObjectStorage["Service"],
    "get" | "getMany" | "put" | "putAll" | "deleteAll" | "deleteMany"
  >,
  timer: Pick<AlarmStore["Service"], "set">,
) =>
  Effect.gen(function* () {
    const alarm = Alarm.expiry(timer);
    const lock = yield* Semaphore.make(1);
    const serial = lock.withPermits(1);
    // Only this immutable pointer survives the anonymous retention window.
    const target = Effect.gen(function* () {
      const raw = yield* storage.get("target");
      return raw === undefined
        ? null
        : yield* Schema.decodeUnknownEffect(EnvironmentId)(raw).pipe(
            Effect.orDie,
          );
    });
    const active = Effect.gen(function* () {
      const raw = yield* storage.get("inbox");
      if (raw === undefined) return null;
      const state = yield* Schema.decodeUnknownEffect(State)(raw).pipe(
        Effect.orDie,
      );
      return state.expires > (yield* Clock.currentTimeMillis) ? state : null;
    });
    return {
      pair: (hash: string, sealed: string) =>
        serial(
          Effect.gen(function* () {
            if ((yield* target) || !(yield* active)) return false;
            yield* storage.put("pair", {
              hash,
              sealed,
              until: (yield* Clock.currentTimeMillis) + 300000,
            });
            return true;
          }),
        ),
      redeem: (hash: string) =>
        serial(
          Effect.gen(function* () {
            if ((yield* target) || !(yield* active)) return null;
            const value = yield* storage.get("pair");
            if (value === undefined) return null;
            const pair = yield* Schema.decodeUnknownEffect(Pairing)(value).pipe(
              Effect.orDie,
            );
            if (
              pair.hash !== hash ||
              pair.until <= (yield* Clock.currentTimeMillis)
            )
              return null;
            yield* storage.deleteMany(["pair"]);
            return pair.sealed;
          }),
        ),
      activeUntil: () =>
        serial(
          Effect.gen(function* () {
            return (yield* target) ? null : ((yield* active)?.expires ?? null);
          }),
        ),
      target: () => serial(target),
      pending: (environmentId: EnvironmentId) =>
        serial(
          Effect.gen(function* () {
            if ((yield* target) !== environmentId || !(yield* active))
              return null;
            return yield* Schema.decodeUnknownEffect(Schema.NullOr(Saved))(
              (yield* storage.get("pending")) ?? null,
            ).pipe(Effect.orDie);
          }),
        ),
      claim: (environmentId: EnvironmentId, saved?: Saved) =>
        serial(
          Effect.gen(function* () {
            const existing = yield* target;
            if (existing !== null) return existing === environmentId;
            if (!(yield* active)) return false;
            yield* storage.putAll({
              target: environmentId,
              ...(saved ? { pending: saved } : {}),
            });
            return true;
          }),
        ),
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
            if (!state || (yield* target)) return null;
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
            // A claim can win while ingest is reading a temporary POST.
            // Never acknowledge such a post into a now-inaccessible inbox.
            if (yield* target) return 503;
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
            Effect.flatMap(target, (kept) =>
              kept === null
                ? storage.deleteAll
                : storage.deleteMany([
                    "inbox",
                    "pending",
                    "pair",
                    ...Array.from({ length: maxRequests }, (_, i) =>
                      String(i + 1),
                    ),
                  ]),
            ),
          ),
        ),
    };
  });
