/**
 * `StatsRepository` on the environment database: reads back the counts the
 * other repositories keep. Every query is a range over the slots' primary
 * key, summed by the database, so its cost follows the length of the window
 * and not the environment's traffic.
 *
 * A slot is stored as milliseconds, and a count with no source under `""`
 * (a primary key cannot hold a null); both are turned back here into what
 * the port speaks of.
 */
import {
  type Range,
  StatsRepository,
} from "@durablehooks/delivery/application/StatsRepository";
import { and, gte, lt, sql } from "drizzle-orm";
import {
  DateTime,
  Duration,
  Effect,
  Layer,
  Schema,
  SchemaTransformation,
} from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { deliveryStats, requestStats } from "./schema.ts";
import { durationColumns } from "./StatsRows.ts";

const Count = Schema.Int;

/** How a count with no source is keyed: see `StatsRows`. */
const SourceKey = Schema.String.pipe(
  Schema.decodeTo(
    Schema.NullOr(Schema.String),
    SchemaTransformation.transform({
      decode: (key) => (key === "" ? null : key),
      encode: (source) => source ?? "",
    }),
  ),
);

const decodeReceived = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      source: SourceKey,
      received: Count,
      verified: Count,
      failed: Count,
      held: Count,
    }),
  ),
);
const decodeHeld = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ at: Schema.DateTimeUtcFromMillis, held: Count }),
  ),
);
const decodeSteps = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      at: Schema.DateTimeUtcFromMillis,
      delivered: Count,
      failed: Count,
      retried: Count,
    }),
  ),
);
const decodeBySource = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      source: SourceKey,
      delivered: Count,
      failed: Count,
      retried: Count,
    }),
  ),
);
const decodeByDestination = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      destination: Schema.String,
      delivered: Count,
      failed: Count,
      retried: Count,
    }),
  ),
);
const decodeDurations = Schema.decodeUnknownEffect(Schema.Array(Count));

const total = (column: Parameters<typeof sql>[1]) =>
  sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

export const layer = Layer.effect(
  StatsRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const requestsIn = (range: Range) =>
      and(
        gte(requestStats.slot, DateTime.toEpochMillis(range.from)),
        lt(requestStats.slot, DateTime.toEpochMillis(range.until)),
      );
    const deliveriesIn = (range: Range) =>
      and(
        gte(deliveryStats.slot, DateTime.toEpochMillis(range.from)),
        lt(deliveryStats.slot, DateTime.toEpochMillis(range.until)),
      );
    const settled = {
      delivered: total(deliveryStats.delivered),
      failed: total(deliveryStats.failed),
      retried: total(deliveryStats.retried),
    };

    const receivedBySource = Effect.fn("StatsRepository.receivedBySource")(
      function* (range: Range) {
        const rows = yield* db
          .select({
            source: requestStats.source,
            received: total(requestStats.received),
            verified: total(requestStats.verified),
            failed: total(requestStats.failed),
            held: total(requestStats.held),
          })
          .from(requestStats)
          .where(requestsIn(range))
          .groupBy(requestStats.source);
        return yield* decodeReceived(rows);
      },
      failAs("StatsRepository.receivedBySource"),
    );

    const heldByStep = Effect.fn("StatsRepository.heldByStep")(function* (
      range: Range,
      step: Duration.Duration,
    ) {
      // The start of the step a slot falls in, counting from `from`.
      const at =
        sql<number>`${requestStats.slot} - ((${requestStats.slot} - ${DateTime.toEpochMillis(range.from)}) % ${Duration.toMillis(step)})`.mapWith(
          Number,
        );
      const rows = yield* db
        .select({ at, held: total(requestStats.held) })
        .from(requestStats)
        .where(requestsIn(range))
        .groupBy(at);
      return yield* decodeHeld(rows);
    }, failAs("StatsRepository.heldByStep"));

    const settledByStep = Effect.fn("StatsRepository.settledByStep")(function* (
      range: Range,
      step: Duration.Duration,
    ) {
      // The start of the step a slot falls in, counting from `from`.
      const at =
        sql<number>`${deliveryStats.slot} - ((${deliveryStats.slot} - ${DateTime.toEpochMillis(range.from)}) % ${Duration.toMillis(step)})`.mapWith(
          Number,
        );
      const rows = yield* db
        .select({ at, ...settled })
        .from(deliveryStats)
        .where(deliveriesIn(range))
        .groupBy(at);
      return yield* decodeSteps(rows);
    }, failAs("StatsRepository.settledByStep"));

    const settledBySource = Effect.fn("StatsRepository.settledBySource")(
      function* (range: Range) {
        const rows = yield* db
          .select({ source: deliveryStats.source, ...settled })
          .from(deliveryStats)
          .where(deliveriesIn(range))
          .groupBy(deliveryStats.source);
        return yield* decodeBySource(rows);
      },
      failAs("StatsRepository.settledBySource"),
    );

    const settledByDestination = Effect.fn(
      "StatsRepository.settledByDestination",
    )(function* (range: Range) {
      const rows = yield* db
        .select({ destination: deliveryStats.destination, ...settled })
        .from(deliveryStats)
        .where(deliveriesIn(range))
        .groupBy(deliveryStats.destination);
      return yield* decodeByDestination(rows);
    }, failAs("StatsRepository.settledByDestination"));

    const durations = Effect.fn("StatsRepository.durations")(function* (
      range: Range,
    ) {
      const rows = yield* db
        .select(
          Object.fromEntries(
            durationColumns.map((name) => [name, total(deliveryStats[name])]),
          ),
        )
        .from(deliveryStats)
        .where(deliveriesIn(range));
      const row = rows[0] ?? {};
      return yield* decodeDurations(
        durationColumns.map((name) => row[name] ?? 0),
      );
    }, failAs("StatsRepository.durations"));

    return StatsRepository.of({
      receivedBySource,
      heldByStep,
      settledByStep,
      settledBySource,
      settledByDestination,
      durations,
    });
  }),
);
