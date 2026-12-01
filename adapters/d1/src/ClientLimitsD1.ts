/**
 * `ClientLimits` on the control database: a count per key in the window
 * under way (`client_counts`). Taking a place is one insert that, for a key
 * already there, starts a new window at one if the last has ended, or
 * counts one more if the window has room, and returns the row only if it
 * wrote it. SQLite runs the statement whole, so two requests at once get
 * no more places between them than the window has left, on whichever
 * isolate they run.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { lt, lte, sql } from "drizzle-orm";
import { DateTime, Duration, Effect, Layer } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { clientCounts } from "./schema.ts";

export const layer = Layer.effect(
  ClientLimits,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const take = Effect.fn("ClientLimits.take")(function* (
      key: string,
      at: DateTime.Utc,
      limit: { readonly window: Duration.Duration; readonly max: number },
    ) {
      const now = DateTime.toEpochMillis(at);
      const since = now - Duration.toMillis(limit.window);
      // Each side of `set` reads the row as it was before this statement.
      const ended = lte(clientCounts.windowStartedAt, since);
      const written = yield* db
        .insert(clientCounts)
        .values({ key, windowStartedAt: now, count: 1 })
        .onConflictDoUpdate({
          target: clientCounts.key,
          set: {
            windowStartedAt: sql`case when ${ended} then ${now} else ${clientCounts.windowStartedAt} end`,
            count: sql`case when ${ended} then 1 else ${clientCounts.count} + 1 end`,
          },
          setWhere: sql`${ended} or ${lt(clientCounts.count, limit.max)}`,
        })
        .returning({ key: clientCounts.key });
      return written.length > 0;
    }, failAs("ClientLimits.take"));

    return ClientLimits.of({ take });
  }),
);
