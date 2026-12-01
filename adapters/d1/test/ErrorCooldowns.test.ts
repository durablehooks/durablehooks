/**
 * The errors' rows of `notice_cooldowns` (`ErrorCooldownsD1`), run for
 * real against SQLite in memory with our migrations applied:
 *
 * - A claim is won once: a second claim of a live row loses, a claim of a
 *   row silent past `staleBefore` wins and starts it afresh.
 * - Counting adds to a row, and saying takes away only what was said, so
 *   what was counted meanwhile stays.
 * - Giving a claim up removes only the claim made at that moment.
 * - Forgetting removes only rows with nothing counted, silent since the
 *   moment given, and never a check's row.
 * - The checks' list (`CooldownRepositoryD1`) never shows an error's row.
 * - Lists of keys longer than a statement may bind are one statement.
 */
import { describe, expect } from "bun:test";
import { CooldownRepository } from "@durablehooks/notices/application/CooldownRepository";
import { ErrorCooldowns } from "@durablehooks/notices/application/ErrorCooldowns";
import { ErrorSample } from "@durablehooks/notices/domain/ErrorTrace";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer } from "effect";
import * as CooldownRepositoryD1 from "../src/CooldownRepositoryD1.ts";
import * as ErrorCooldownsD1 from "../src/ErrorCooldownsD1.ts";
import { TestDatabase } from "./support.ts";

const layer = Layer.mergeAll(
  ErrorCooldownsD1.layer,
  CooldownRepositoryD1.layer,
).pipe(Layer.provideMerge(TestDatabase));

const at = (iso: string) => DateTime.makeUnsafe(iso);

const sample = new ErrorSample({
  worker: "api",
  kind: "HTTP 503",
  where: "GET /v1/workspaces",
  message: "a store was unavailable",
});

const claimAt = (
  key: string,
  when: string,
  count = 1,
  staleBefore = "2026-12-01T00:00:00Z",
) =>
  Effect.flatMap(ErrorCooldowns, (rows) =>
    rows.claim({
      key,
      sample,
      count,
      at: at(when),
      staleBefore: at(staleBefore),
    }),
  );

describe("ErrorCooldownsD1", () => {
  it.effect(
    "a claim is won once while its row is live, and again once it is stale",
    () =>
      Effect.gen(function* () {
        const rows = yield* ErrorCooldowns;
        expect(yield* claimAt("error:a", "2026-12-01T10:00:00Z", 3)).toBe(true);
        expect(yield* claimAt("error:a", "2026-12-01T10:01:00Z")).toBe(false);

        const [entry] = yield* rows.list;
        expect(entry?.key).toBe("error:a");
        expect(entry?.sample).toEqual(sample);
        expect(entry?.pending).toBe(3);
        expect(entry?.seenAt).toEqual(at("2026-12-01T10:00:00Z"));

        // Silent since before 11:00: stale, so claimed anew.
        expect(
          yield* claimAt(
            "error:a",
            "2026-12-01T17:00:00Z",
            2,
            "2026-12-01T11:00:00Z",
          ),
        ).toBe(true);
        const [fresh] = yield* rows.list;
        expect(fresh?.firstAt).toEqual(at("2026-12-01T17:00:00Z"));
        expect(fresh?.pending).toBe(2);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("counting adds, and saying takes away only what was said", () =>
    Effect.gen(function* () {
      const rows = yield* ErrorCooldowns;
      yield* claimAt("error:a", "2026-12-01T10:00:00Z", 1);
      yield* claimAt("error:b", "2026-12-01T10:00:00Z", 1);
      yield* rows.said({
        counts: [{ key: "error:a", count: 1 }],
        at: at("2026-12-01T10:00:00Z"),
      });
      yield* rows.count({
        key: "error:a",
        count: 5,
        at: at("2026-12-01T10:30:00Z"),
      });
      // The roll-up reads 5, and 2 more arrive before it says so.
      yield* rows.count({
        key: "error:a",
        count: 2,
        at: at("2026-12-01T10:40:00Z"),
      });
      yield* rows.said({
        counts: [
          { key: "error:a", count: 5 },
          { key: "error:b", count: 4 },
        ],
        at: at("2026-12-01T11:10:00Z"),
      });

      const entries = yield* rows.list;
      expect(entries.map((entry) => [entry.key, entry.pending])).toEqual([
        ["error:a", 2],
        ["error:b", 0],
      ]);
      expect(entries[0]?.lastAt).toEqual(at("2026-12-01T11:10:00Z"));
      expect(entries[0]?.seenAt).toEqual(at("2026-12-01T10:40:00Z"));
      // Counting a row that is not there does nothing.
      yield* rows.count({
        key: "error:none",
        count: 1,
        at: at("2026-12-01T12:00:00Z"),
      });
      expect(yield* rows.list).toHaveLength(2);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "giving a claim up removes only the claim made at that moment",
    () =>
      Effect.gen(function* () {
        const rows = yield* ErrorCooldowns;
        yield* claimAt("error:a", "2026-12-01T10:00:00Z");
        yield* rows.release({
          key: "error:a",
          at: at("2026-12-01T09:00:00Z"),
          count: 1,
        });
        expect(yield* rows.list).toHaveLength(1);
        yield* rows.release({
          key: "error:a",
          at: at("2026-12-01T10:00:00Z"),
          count: 1,
        });
        expect(yield* rows.list).toEqual([]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "giving a claim up keeps what another notifier counted since, even in the same moment",
    () =>
      Effect.gen(function* () {
        const rows = yield* ErrorCooldowns;
        yield* claimAt("error:a", "2026-12-01T10:00:00Z", 2);
        // Another invocation hears it again, before the claim is given up.
        yield* rows.count({
          key: "error:a",
          count: 3,
          at: at("2026-12-01T10:00:00Z"),
        });
        yield* rows.release({
          key: "error:a",
          at: at("2026-12-01T10:00:00Z"),
          count: 2,
        });
        expect(
          (yield* rows.list).map((entry) => [entry.key, entry.pending]),
        ).toEqual([["error:a", 5]]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "forgets only silent rows with nothing counted, never a check's",
    () =>
      Effect.gen(function* () {
        const rows = yield* ErrorCooldowns;
        const checks = yield* CooldownRepository;
        yield* claimAt("error:silent", "2026-12-01T01:00:00Z", 1);
        yield* claimAt("error:counted", "2026-12-01T01:00:00Z", 1);
        yield* claimAt("error:recent", "2026-12-01T09:00:00Z", 1);
        yield* rows.said({
          counts: [
            { key: "error:silent", count: 1 },
            { key: "error:recent", count: 1 },
          ],
          at: at("2026-12-01T09:00:00Z"),
        });
        yield* checks.said({
          key: "canary",
          check: "canary",
          at: at("2026-12-01T01:00:00Z"),
        });

        yield* rows.forget({
          keys: ["error:silent", "error:counted", "error:recent", "canary"],
          before: at("2026-12-01T05:00:00Z"),
        });
        expect((yield* rows.list).map((entry) => entry.key)).toEqual([
          "error:counted",
          "error:recent",
        ]);
        expect((yield* checks.list).map((entry) => entry.key)).toEqual([
          "canary",
        ]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("the checks' list passes over the errors' rows", () =>
    Effect.gen(function* () {
      const checks = yield* CooldownRepository;
      yield* claimAt("error:a", "2026-12-01T10:00:00Z");
      yield* checks.said({
        key: "operators",
        check: "operators",
        at: at("2026-12-01T10:00:00Z"),
      });
      expect((yield* checks.list).map((entry) => entry.key)).toEqual([
        "operators",
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "says and forgets more rows than a statement may bind, in one",
    () =>
      Effect.gen(function* () {
        const rows = yield* ErrorCooldowns;
        const keys = Array.from({ length: 150 }, (_, n) => `error:${n}`);
        for (const key of keys) {
          yield* claimAt(key, "2026-12-01T01:00:00Z");
        }
        yield* rows.said({
          counts: keys.map((key) => ({ key, count: 1 })),
          at: at("2026-12-01T02:00:00Z"),
        });
        expect((yield* rows.list).every((entry) => entry.pending === 0)).toBe(
          true,
        );
        yield* rows.forget({ keys, before: at("2026-12-01T09:00:00Z") });
        expect(yield* rows.list).toEqual([]);
      }).pipe(Effect.provide(layer)),
  );
});
