/**
 * `CodeTryRepository` on the control database: how many times a code was
 * tried for each address in the hour being counted (`code_tries`).
 *
 * Counting is one insert that, for an address already there, starts a new
 * hour at one if the last has ended, or counts one more, and returns the
 * row as it wrote it. SQLite runs the statement whole, so two tries at once
 * are both counted, on whichever isolate they run, and each is told the
 * count its own made. Every try is written, a refused one too: the count
 * only grows past the limit within an hour that refuses it anyway.
 * Repeated after a transient failure that had applied (`RetryingD1`), a try
 * is counted twice, which can only refuse sooner.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { CodeTryRepository } from "@durablehooks/tenancy/application/CodeTryRepository";
import { lte, sql } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { codeTries } from "./schema.ts";

export const layer = Layer.effect(
  CodeTryRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const count = Effect.fn("CodeTryRepository.count")(function* (
      address: string,
      at: DateTime.Utc,
      hourSince: DateTime.Utc,
    ) {
      const now = DateTime.toEpochMillis(at);
      // Each side of `set` reads the row as it was before this statement.
      const ended = lte(
        codeTries.hourStartedAt,
        DateTime.toEpochMillis(hourSince),
      );
      const written = yield* db
        .insert(codeTries)
        .values({ address, hourStartedAt: now, hourCount: 1 })
        .onConflictDoUpdate({
          target: codeTries.address,
          set: {
            hourStartedAt: sql`case when ${ended} then ${now} else ${codeTries.hourStartedAt} end`,
            hourCount: sql`case when ${ended} then 1 else ${codeTries.hourCount} + 1 end`,
          },
        })
        .returning({
          hourStartedAt: codeTries.hourStartedAt,
          hourCount: codeTries.hourCount,
        });
      const row = written[0];
      if (row === undefined) {
        // An upsert with no condition always writes its row.
        return yield* Effect.die("counting a code's try wrote nothing");
      }
      return {
        hourStartedAt: DateTime.makeUnsafe(row.hourStartedAt),
        count: row.hourCount,
      };
    }, failAs("CodeTryRepository.count"));

    return CodeTryRepository.of({ count });
  }),
);
