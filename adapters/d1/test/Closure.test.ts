/** Operator approval and purge progress are independent. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as Closure from "../src/Closure.ts";
import { closureReadiness, pendingPurges } from "../src/schema.ts";
import { TestDatabase } from "./support.ts";

it.effect(
  "only approval for the current closure protocol enables deletion",
  () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      expect(yield* Closure.enabled(db)).toBe(false);
      const verifiedAt = "2026-12-01 00:00:00";
      yield* db
        .insert(closureReadiness)
        .values({ protocol: "closure-v0", verifiedAt });
      expect(yield* Closure.enabled(db)).toBe(false);
      yield* db
        .insert(closureReadiness)
        .values({ protocol: "closure-v1", verifiedAt });
      expect(yield* Closure.enabled(db)).toBe(true);
      yield* db.delete(closureReadiness);
      expect(yield* Closure.enabled(db)).toBe(false);
    }).pipe(Effect.provide(TestDatabase), Effect.orDie),
);

it.effect("a failed batch stays queued behind the next purge", () =>
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    const jobs = Array.from({ length: 26 }, (_, i) => ({
      environmentId: "env_" + String(i).padStart(26, "0"),
      workspaceId: "ws",
    }));
    yield* db.insert(pendingPurges).values(jobs);
    const first = yield* Closure.pending(db);
    expect(first).toHaveLength(25);
    // No acknowledgements. The next sweep must still reach every waiting job.
    const next = yield* Closure.pending(db);
    expect(
      new Set([...first, ...next].map((job) => job.environmentId)).size,
    ).toBe(26);
    expect(yield* db.select().from(pendingPurges)).toHaveLength(26);
    for (const job of first) yield* Closure.done(db, job.environmentId);
    expect(
      (yield* Closure.pending(db)).map((job) => String(job.environmentId)),
    ).toEqual(jobs.slice(25).map((job) => job.environmentId));
  }).pipe(Effect.provide(TestDatabase), Effect.orDie),
);
