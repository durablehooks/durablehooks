/** One fixed expiry, independent of activity. Serialise the quota check
 * through the write, and commit each capture and count in a single put.
 * Separate keys keep every value below the storage limit. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { ObjectStorage } from "./ObjectStorage.ts";
import {
  Capture,
  lifetimeSeconds,
  maxRequests,
  maxExamples,
} from "@durablehooks/api/GuestInbox";
import * as Alarm from "./Alarm.ts";
import type { AlarmStore } from "./AlarmStore.ts";
import { Clock, Effect, Schema, Semaphore } from "effect";

const Pairing = Schema.Struct({
  hash: Schema.String,
  sealed: Schema.String,
  until: Schema.Number,
});
const State = Schema.Struct({
  expires: Schema.Number,
  count: Schema.Number,
  examples: Schema.optionalKey(Schema.Number),
});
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
      target: () => serial(target),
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
      claim: (environmentId: EnvironmentId) =>
        serial(
          Effect.gen(function* () {
            const existing = yield* target;
            if (existing !== null) return existing === environmentId;
            if (!(yield* active)) return false;
            yield* storage.put("target", environmentId);
            return true;
          }),
        ),
      create: () =>
        serial(
          Effect.gen(function* () {
            const expires =
              (yield* Clock.currentTimeMillis) + lifetimeSeconds * 1000;
            yield* alarm.schedule(expires);
            yield* storage.put("inbox", { expires, count: 0, examples: 0 });
            return expires;
          }),
        ),
      count: () =>
        serial(
          Effect.gen(function* () {
            if (yield* target) return null;
            return (yield* active)?.count ?? null;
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
      capture: (contentType: string, body: string, example?: string) =>
        serial(
          Effect.gen(function* () {
            const state = yield* active;
            // A claim can win while ingest is reading a temporary POST.
            // Never acknowledge such a post into a now-inaccessible inbox.
            if (yield* target) return 503;
            if (!state) return 404;
            // Keep the sequence shared for ordering and polling. Older inboxes
            // did not split their allowance, so recover it once on the next write.
            let examples = state.examples;
            if (examples === undefined) {
              const previous = yield* storage.getMany(
                Array.from({ length: state.count }, (_, i) => String(i + 1)),
              );
              examples = 0;
              for (const value of previous.values()) {
                const row = yield* Schema.decodeUnknownEffect(Capture)(
                  value,
                ).pipe(Effect.orDie);
                if (row.example !== undefined) examples++;
              }
            }
            if (
              example !== undefined
                ? examples >= maxExamples
                : state.count - examples >= maxRequests
            )
              return 429;
            const count = state.count + 1;
            const at = yield* Clock.currentTimeMillis;
            yield* storage.putAll({
              inbox: {
                ...state,
                count,
                examples: examples + (example === undefined ? 0 : 1),
              },
              [String(count)]: {
                at,
                contentType,
                body,
                ...(example ? { example } : {}),
              },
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
                    "pair",
                    ...Array.from(
                      { length: maxRequests + maxExamples },
                      (_, i) => String(i + 1),
                    ),
                  ]),
            ),
          ),
        ),
    };
  });
