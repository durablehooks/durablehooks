/**
 * The environment's change log, both ways. Each repository turns a
 * context's events into rows (`rows`) and inserts them in the same
 * transaction as the change they record. The relay's watchers read them
 * back (`latest`, `after`), in the order they were written, by their
 * sequence (docs/relay.md, section 1, "Watchers").
 *
 * The reads are here rather than behind a port in a context. The log is
 * written by two contexts, delivery and routing, and read whole, row by
 * row, by the environment object, which forwards each row as stored and
 * decides nothing from it: no use case reads it, so no context owns it.
 * A context that needs to read its own history gets a port of its own:
 * the delivery context's is `DeliveryHistory`, a request's timeline, on
 * `forSubjects`.
 */
import { asc, gt, inArray, max } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { changeLog } from "./schema.ts";

type ChangeLogRow = typeof changeLog.$inferInsert;

export const rows = <
  Event extends { readonly _tag: string; readonly occurredAt: DateTime.Utc },
  E,
>(
  events: ReadonlyArray<Event>,
  options: {
    /** Encodes an event to its JSON form. */
    readonly encode: (event: Event) => Effect.Effect<Schema.Json, E>;
    /** The identifier of the thing an event is about. */
    readonly subjectId: (event: Event) => string;
  },
): Effect.Effect<Array<ChangeLogRow>, E> =>
  Effect.forEach(events, (event) =>
    Effect.map(options.encode(event), (payload) => ({
      occurredAt: DateTime.toEpochMillis(event.occurredAt),
      kind: event._tag,
      subjectId: options.subjectId(event),
      payload,
    })),
  );

/** One row of the log, as it was written. */
export const Logged = Schema.Struct({
  /** Counts up from 1, one per row, never reused. */
  seq: Schema.Int,
  occurredAt: Schema.DateTimeUtcFromMillis,
  /** The event's tag, such as `RequestReceived`. */
  kind: Schema.String,
  subjectId: Schema.String,
  /** The event's JSON form, as its Schema encoded it then. */
  payload: Schema.Json,
});
export type Logged = typeof Logged.Type;

const decodeLogged = Schema.decodeUnknownEffect(Schema.Array(Logged));
const decodeLatest = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ seq: Schema.NullOr(Schema.Int) })),
);

/** The sequence of the newest row, or 0 when nothing was ever written. */
export const latest = Effect.gen(function* () {
  const db = yield* Database;
  const found = yield* decodeLatest(
    yield* db.select({ seq: max(changeLog.seq) }).from(changeLog),
  );
  return found[0]?.seq ?? 0;
}).pipe(failAs("ChangeLog.latest"), Effect.withSpan("ChangeLog.latest"));

/**
 * At most `limit` rows written after the row `sequence`, oldest first. The
 * sequence is the primary key, so this reads only what it returns.
 */
export const after = Effect.fn("ChangeLog.after")(function* (
  sequence: number,
  limit: number,
) {
  const db = yield* Database;
  return yield* decodeLogged(
    yield* db
      .select({
        seq: changeLog.seq,
        occurredAt: changeLog.occurredAt,
        kind: changeLog.kind,
        subjectId: changeLog.subjectId,
        payload: changeLog.payload,
      })
      .from(changeLog)
      .where(gt(changeLog.seq, sequence))
      .orderBy(asc(changeLog.seq))
      .limit(limit),
  );
}, failAs("ChangeLog.after"));

/**
 * Every row whose subject is one of `subjects`, oldest first, by the
 * index on `subject_id`. A hundred identifiers bind a hundred values, so
 * the list is read in runs that each stay under the limit
 * (`BoundParameters`), and the runs put back in order.
 */
export const forSubjects = Effect.fn("ChangeLog.forSubjects")(function* (
  subjects: ReadonlyArray<string>,
) {
  const db = yield* Database;
  const runs = yield* Effect.forEach(
    BoundParameters.chunks([...new Set(subjects)], 1),
    (run) =>
      db
        .select({
          seq: changeLog.seq,
          occurredAt: changeLog.occurredAt,
          kind: changeLog.kind,
          subjectId: changeLog.subjectId,
          payload: changeLog.payload,
        })
        .from(changeLog)
        .where(inArray(changeLog.subjectId, [...run]))
        .orderBy(asc(changeLog.seq)),
  );
  const found = yield* decodeLogged(runs.flat());
  return [...found].sort((a, b) => a.seq - b.seq);
}, failAs("ChangeLog.forSubjects"));
