/** `RoutingRepository` on the environment database. */
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingRepository } from "@durablehooks/routing/application/RoutingRepository";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { RoutingEvent } from "@durablehooks/routing/domain/RoutingEvent";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { changeLog, routing } from "./schema.ts";

/** The one row of `routing`. */
const rowId = 1;

const DefinitionJson = Schema.toCodecJson(RoutingDefinition);

const RoutingRow = Schema.Struct({
  version: Schema.Int,
  appliedAt: Schema.DateTimeUtcFromMillis,
  definition: DefinitionJson,
});

const decodeRow = Schema.decodeUnknownEffect(RoutingRow);
const encodeDefinition = Schema.encodeEffect(DefinitionJson);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(RoutingEvent));

export const layer = Layer.effect(
  RoutingRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const load = Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(routing)
        .where(eq(routing.id, rowId))
        .limit(1);
      const row = rows[0];
      if (row === undefined) {
        return Option.none<AppliedRouting>();
      }
      return Option.some(new AppliedRouting(yield* decodeRow(row)));
    }).pipe(
      failAs("RoutingRepository.load"),
      Effect.withSpan("RoutingRepository.load"),
    );

    const save = Effect.fn("RoutingRepository.save")(function* (
      applied: AppliedRouting,
      events: ReadonlyArray<RoutingEvent>,
    ) {
      if (applied.appliedAt === null) {
        // Only `AppliedRouting.none` has no time, and it is never saved.
        return yield* Effect.die(
          new Error("Routing that was never applied cannot be stored"),
        );
      }
      const definition = yield* encodeDefinition(applied.definition);
      const logRows = yield* ChangeLog.rows(events, {
        encode: encodeEvent,
        subjectId: () => "routing",
      });
      const values = {
        version: applied.version,
        appliedAt: DateTime.toEpochMillis(applied.appliedAt),
        definition,
      };

      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .insert(routing)
            .values({ id: rowId, ...values })
            .onConflictDoUpdate({ target: routing.id, set: values });
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
        }),
      );
    }, failAs("RoutingRepository.save"));

    return RoutingRepository.of({ load, save });
  }),
);
