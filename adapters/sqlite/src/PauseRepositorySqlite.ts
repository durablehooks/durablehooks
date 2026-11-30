/**
 * `PauseRepository` on the environment database: the one row of `pause`,
 * there while the environment is paused. Each method is one statement, so
 * pausing twice and resuming twice are harmless.
 */
import { PauseRepository } from "@durablehooks/delivery/application/PauseRepository";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { pause } from "./schema.ts";

/** The one row of `pause`. */
const rowId = 1;

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ pausedAt: Schema.DateTimeUtcFromMillis })),
);

export const layer = Layer.effect(
  PauseRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const pausedSince = Effect.gen(function* () {
      const rows = yield* db
        .select({ pausedAt: pause.pausedAt })
        .from(pause)
        .where(eq(pause.id, rowId))
        .limit(1);
      const [row] = yield* decodeRows(rows);
      return Option.map(Option.fromNullishOr(row), (found) => found.pausedAt);
    }).pipe(
      failAs("PauseRepository.pausedSince"),
      Effect.withSpan("PauseRepository.pausedSince"),
    );

    const pauseAt = Effect.fn("PauseRepository.pause")(function* (
      at: DateTime.Utc,
    ) {
      // A row already there is the first pause, and is kept.
      const rows = yield* db
        .insert(pause)
        .values({ id: rowId, pausedAt: DateTime.toEpochMillis(at) })
        .onConflictDoUpdate({ target: pause.id, set: { id: rowId } })
        .returning({ pausedAt: pause.pausedAt });
      const [row] = yield* decodeRows(rows);
      return row === undefined ? at : row.pausedAt;
    }, failAs("PauseRepository.pause"));

    const resume = db
      .delete(pause)
      .where(eq(pause.id, rowId))
      .pipe(
        Effect.asVoid,
        failAs("PauseRepository.resume"),
        Effect.withSpan("PauseRepository.resume"),
      );

    return PauseRepository.of({ pausedSince, pause: pauseAt, resume });
  }),
);
