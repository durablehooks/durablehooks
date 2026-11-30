/**
 * `OperatorLogRepository` on the control database. Every method is one
 * statement: D1 holds no transaction, which is why the log writes an
 * action before it is done and ends it after.
 *
 * A page can be narrowed to one operator, action, outcome or target; the
 * history of one target reads `operator_log_target`.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import {
  type LogFilter,
  OperatorLogRepository,
} from "@durablehooks/tenancy/application/OperatorLogRepository";
import {
  ActionName,
  OperatorAction,
  OperatorActionId,
  Outcome,
  Reason,
  TargetKind,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { and, desc, eq, lt, type SQL, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { operatorLog } from "./schema.ts";

const Row = Schema.Struct({
  id: OperatorActionId,
  at: Schema.DateTimeUtcFromMillis,
  operatorUserId: Schema.NullOr(UserId),
  operatorEmail: Schema.String,
  action: ActionName,
  targetKind: Schema.NullOr(TargetKind),
  targetId: Schema.NullOr(Schema.String),
  targetLabel: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Reason),
  outcome: Outcome,
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toActions = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map(
      ({ targetKind, targetId, targetLabel, ...row }) =>
        new OperatorAction({
          ...row,
          target:
            targetKind === null || targetId === null
              ? null
              : {
                  kind: targetKind,
                  id: targetId,
                  ...(targetLabel === null ? {} : { label: targetLabel }),
                },
        }),
    ),
  );

export const layer = Layer.effect(
  OperatorLogRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const add = Effect.fn("OperatorLogRepository.add")(function* (
      action: OperatorAction,
    ) {
      yield* db.insert(operatorLog).values({
        id: action.id,
        at: DateTime.toEpochMillis(action.at),
        operatorUserId: action.operatorUserId,
        operatorEmail: action.operatorEmail,
        action: action.action,
        targetKind: action.target?.kind ?? null,
        targetId: action.target?.id ?? null,
        targetLabel: action.target?.label ?? null,
        reason: action.reason,
        outcome: action.outcome,
        endedAt:
          action.endedAt === null
            ? null
            : DateTime.toEpochMillis(action.endedAt),
      });
    }, failAs("OperatorLogRepository.add"));

    const end = Effect.fn("OperatorLogRepository.end")(function* (input: {
      readonly id: OperatorActionId;
      readonly outcome: Exclude<Outcome, "started">;
      readonly endedAt: DateTime.Utc;
      readonly operatorUserId: UserId | null;
    }) {
      yield* db
        .update(operatorLog)
        .set({
          outcome: input.outcome,
          endedAt: DateTime.toEpochMillis(input.endedAt),
          // Filled in when it was unknown at the start; never replaced.
          operatorUserId: sql`coalesce(${operatorLog.operatorUserId}, ${input.operatorUserId})`,
        })
        .where(eq(operatorLog.id, input.id));
    }, failAs("OperatorLogRepository.end"));

    const list = Effect.fn("OperatorLogRepository.list")(function* (
      query: {
        readonly limit: number;
        readonly before: OperatorActionId | undefined;
      } & LogFilter,
    ) {
      const conditions: Array<SQL> = [];
      if (query.before !== undefined) {
        conditions.push(lt(operatorLog.id, query.before));
      }
      if (query.operator !== undefined) {
        conditions.push(
          sql`lower(${operatorLog.operatorEmail}) = ${query.operator}`,
        );
      }
      if (query.action !== undefined) {
        conditions.push(eq(operatorLog.action, query.action));
      }
      if (query.outcome !== undefined) {
        conditions.push(eq(operatorLog.outcome, query.outcome));
      }
      if (query.target !== undefined) {
        // With `id` last in `operator_log_target`, one thing's history is
        // read from that index in the order it is listed.
        conditions.push(
          eq(operatorLog.targetKind, query.target.kind),
          eq(operatorLog.targetId, query.target.id),
        );
      }
      const rows = yield* db
        .select()
        .from(operatorLog)
        .where(and(...conditions))
        .orderBy(desc(operatorLog.id))
        .limit(query.limit);
      return yield* toActions(rows);
    }, failAs("OperatorLogRepository.list"));

    return OperatorLogRepository.of({ add, end, list });
  }),
);
