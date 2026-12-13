/** A full batch of failing objects must not keep later closures from being purged. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as Closure from "../src/Closure.ts";
import { pendingPurges } from "../src/schema.ts";
import { TestDatabase } from "./support.ts";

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
