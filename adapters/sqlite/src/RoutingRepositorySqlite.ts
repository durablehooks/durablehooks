/**
 * `RoutingRepository` on the environment database: one row, written only
 * over the version the caller read, in the same transaction as its
 * change-log rows.
 */
import { EndpointGeneration } from "@durablehooks/kernel/EndpointGeneration";
import { Added } from "@durablehooks/routing/domain/Added";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingRepository } from "@durablehooks/routing/application/RoutingRepository";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { RoutingEvent } from "@durablehooks/routing/domain/RoutingEvent";
import { and, eq, isNull } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { changeLog, routing, secrets } from "./schema.ts";

/** The one row of `routing`. */
const rowId = 1;

const DefinitionJson = Schema.toCodecJson(RoutingDefinition);

const AddedJson = Schema.toCodecJson(Added);

const RoutingRow = Schema.Struct({
  version: Schema.Int,
  appliedAt: Schema.DateTimeUtcFromMillis,
  // Old workers must reject versioned routing rather than dispatch a retired
  // delivery by name. Keep the wrapper even after the last subscriber leaves.
  definition: Schema.Union([
    DefinitionJson,
    Schema.Struct({ subscriberRouting: DefinitionJson }),
  ]),
  endpointGenerations: Schema.NullOr(
    Schema.Record(Schema.String, EndpointGeneration),
  ),
  // `NULL` on a row stored before `added` was: nothing added.
  added: Schema.NullOr(AddedJson),
});

const decodeRow = Schema.decodeUnknownEffect(RoutingRow);
const encodeDefinition = Schema.encodeEffect(DefinitionJson);
const encodeAdded = Schema.encodeEffect(AddedJson);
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
      const { definition, endpointGenerations, ...decoded } =
        yield* decodeRow(row);
      return Option.some(
        new AppliedRouting({
          ...decoded,
          definition:
            "subscriberRouting" in definition
              ? definition.subscriberRouting
              : definition,
          ...(endpointGenerations === null ? {} : { endpointGenerations }),
          added: decoded.added ?? Added.none,
        }),
      );
    }).pipe(
      failAs("RoutingRepository.load"),
      Effect.withSpan("RoutingRepository.load"),
    );

    const saveReviewed = Effect.fn("RoutingRepository.save")(function* (
      applied: AppliedRouting,
      events: ReadonlyArray<RoutingEvent>,
      over: number,
      requiredSources: ReadonlyArray<string>,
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
        definition:
          applied.endpointGenerations === undefined
            ? definition
            : { subscriberRouting: definition },
        endpointGenerations: applied.endpointGenerations ?? null,
        added: yield* encodeAdded(applied.added),
      };

      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          const stored = yield* tx
            .select({ version: routing.version })
            .from(routing)
            .where(eq(routing.id, rowId))
            .limit(1);
          if ((stored[0]?.version ?? 0) !== over) {
            return false;
          }
          if (requiredSources.length > 0) {
            // Removal does not advance the routing version. Read only names,
            // excluding destination keys and secrets in their overlap period.
            const current = yield* tx
              .select({ name: secrets.name })
              .from(secrets)
              .where(
                and(eq(secrets.kind, "source"), isNull(secrets.acceptedUntil)),
              );
            const names = new Set(current.map((row) => row.name));
            if (requiredSources.some((name) => !names.has(name)))
              return "MissingSecret" as const;
          }
          yield* tx
            .insert(routing)
            .values({ id: rowId, ...values })
            .onConflictDoUpdate({ target: routing.id, set: values });
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
          return true;
        }),
      );
    }, failAs("RoutingRepository.save"));

    return RoutingRepository.of({
      load,
      saveReviewed,
      save: (next, events, over) =>
        saveReviewed(next, events, over, []).pipe(
          Effect.map((result) => result === true),
        ),
    });
  }),
);
