/**
 * `LimitsRepository` on the environment database: the one row of
 * `limits`, there once the environment has been told any.
 *
 * Every webhook reads it, so this instance keeps what it last read or
 * wrote: only `save` changes the row, and the environment's calls run one
 * at a time, so what is kept is what is stored. Only a finished answer is
 * kept, never a read in flight.
 */
import {
  Decision,
  LimitsRepository,
} from "@durablehooks/delivery/application/LimitsRepository";
import { Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { limits } from "./schema.ts";

/** The one row of `limits`. */
const rowId = 1;

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      refuseUntil: Schema.NullOr(Schema.DateTimeUtcFromMillis),
      refuseHeldUntil: Schema.NullOr(Schema.DateTimeUtcFromMillis),
      historyDays: Schema.NullOr(Schema.Int),
      decision: Schema.NullOr(Schema.fromJsonString(Decision)),
    }),
  ),
);

const millisOrNull = (time: DateTime.Utc | null) =>
  time === null ? null : DateTime.toEpochMillis(time);

export const layer = Layer.effect(
  LimitsRepository,
  Effect.gen(function* () {
    const db = yield* Database;
    let known: Limits | undefined;
    let decision: Decision | null = null;

    const current = Effect.suspend(() =>
      known !== undefined
        ? Effect.succeed(known)
        : Effect.gen(function* () {
            const rows = yield* db
              .select({
                refuseUntil: limits.refuseUntil,
                refuseHeldUntil: limits.refuseHeldUntil,
                historyDays: limits.historyDays,
                decision: limits.decision,
              })
              .from(limits)
              .where(eq(limits.id, rowId))
              .limit(1);
            const [row] = yield* decodeRows(rows);
            const read =
              row === undefined
                ? Limits.none
                : new Limits({
                    intake: new Intake({
                      refuseUntil: row.refuseUntil,
                      refuseHeldUntil: row.refuseHeldUntil,
                    }),
                    historyDays: row.historyDays,
                  });
            decision = row?.decision ?? null;
            known = read;
            return read;
          }),
    ).pipe(
      failAs("LimitsRepository.current"),
      Effect.withSpan("LimitsRepository.current"),
    );

    const save = Effect.fn("LimitsRepository.save")(function* (
      told: Limits,
      stamp: Decision,
    ) {
      const values = {
        refuseUntil: millisOrNull(told.intake.refuseUntil),
        refuseHeldUntil: millisOrNull(told.intake.refuseHeldUntil),
        historyDays: told.historyDays,
        decision: JSON.stringify(stamp),
      };
      // Forgotten first: a write that fails leaves the next read to say.
      known = undefined;
      yield* db
        .insert(limits)
        .values({ id: rowId, ...values })
        .onConflictDoUpdate({ target: limits.id, set: values });
      decision = stamp;
      known = told;
    }, failAs("LimitsRepository.save"));

    return LimitsRepository.of({
      current,
      save,
      decision: Effect.map(current, () => decision),
    });
  }),
);
