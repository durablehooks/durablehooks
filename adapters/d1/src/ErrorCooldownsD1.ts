/**
 * `ErrorCooldowns` on the control database: the errors' rows of
 * `notice_cooldowns` (key `error:<signature>`, check `errors`), beside the
 * checks' rows, which `CooldownRepositoryD1` keeps and lists without
 * these. Every method is one statement, since D1 holds no transaction.
 *
 * - `claim` is an upsert that only writes over a row that has heard
 *   nothing since `staleBefore`, and answers the key it wrote: a row back
 *   is a claim won, none is a row already live. Two notifiers claiming one
 *   signature at once cannot both win.
 * - `count` and `said` add to and take from `pending` in the database, so
 *   what one notifier counts while another says is never lost.
 * - `release` deletes only the claim's own row as it made it: claimed at
 *   that moment, never said since, and with only the claim's own count
 *   pending, so occurrences another notifier counted meanwhile are kept.
 * - A list of keys, or of keys with counts, is sent as one JSON value,
 *   read with `json_each`, as the directory's reads by a list are: D1
 *   binds at most 100 values to a statement.
 *
 * The error itself is kept as its JSON form (`detail`); one that does not
 * decode is read back as null, and said as "a Worker".
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import {
  type Counted,
  ErrorCooldowns,
} from "@durablehooks/notices/application/ErrorCooldowns";
import { ErrorEntry } from "@durablehooks/notices/domain/ErrorGroups";
import { ErrorSample } from "@durablehooks/notices/domain/ErrorTrace";
import { and, asc, eq, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { noticeCooldowns } from "./schema.ts";

/** The check name the errors' rows carry, apart from every check's. */
export const errorsCheck = "errors";

const SampleJson = Schema.fromJsonString(ErrorSample);
const encodeSample = Schema.encodeSync(SampleJson);
const decodeSample = Schema.decodeUnknownOption(SampleJson);

const Row = Schema.Struct({
  key: Schema.NonEmptyString,
  firstAt: Schema.DateTimeUtcFromMillis,
  lastAt: Schema.DateTimeUtcFromMillis,
  seenAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  pending: Schema.Int,
  detail: Schema.NullOr(Schema.String),
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const millis = (at: DateTime.Utc) => DateTime.toEpochMillis(at);

export const layer = Layer.effect(
  ErrorCooldowns,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const claim = Effect.fn("ErrorCooldowns.claim")(function* (input: {
      readonly key: string;
      readonly sample: ErrorSample;
      readonly count: number;
      readonly at: DateTime.Utc;
      readonly staleBefore: DateTime.Utc;
    }) {
      const at = millis(input.at);
      const fresh = {
        checkName: errorsCheck,
        firstAt: at,
        lastAt: at,
        seenAt: at,
        pending: input.count,
        detail: encodeSample(input.sample),
      };
      const written = yield* db
        .insert(noticeCooldowns)
        .values({ key: input.key, ...fresh })
        .onConflictDoUpdate({
          target: noticeCooldowns.key,
          set: fresh,
          setWhere: sql`coalesce(${noticeCooldowns.seenAt}, ${noticeCooldowns.lastAt}) < ${millis(input.staleBefore)}`,
        })
        .returning({ key: noticeCooldowns.key });
      return written.length > 0;
    }, failAs("ErrorCooldowns.claim"));

    const count = Effect.fn("ErrorCooldowns.count")(function* (
      input: Counted & { readonly at: DateTime.Utc },
    ) {
      yield* db
        .update(noticeCooldowns)
        .set({
          pending: sql`${noticeCooldowns.pending} + ${input.count}`,
          seenAt: sql`max(coalesce(${noticeCooldowns.seenAt}, 0), ${millis(input.at)})`,
        })
        .where(eq(noticeCooldowns.key, input.key));
    }, failAs("ErrorCooldowns.count"));

    const said = Effect.fn("ErrorCooldowns.said")(function* (input: {
      readonly counts: ReadonlyArray<Counted>;
      readonly at: DateTime.Utc;
    }) {
      if (input.counts.length === 0) {
        return;
      }
      const counts = JSON.stringify(input.counts);
      // The count said, for this row, from the list sent.
      const saidOf = sql`(SELECT json_extract(value, '$.count') FROM json_each(${counts}) WHERE json_extract(value, '$.key') = ${noticeCooldowns.key} LIMIT 1)`;
      yield* db
        .update(noticeCooldowns)
        .set({
          pending: sql`max(${noticeCooldowns.pending} - ${saidOf}, 0)`,
          lastAt: millis(input.at),
        })
        .where(
          sql`${noticeCooldowns.key} IN (SELECT json_extract(value, '$.key') FROM json_each(${counts}))`,
        );
    }, failAs("ErrorCooldowns.said"));

    const release = Effect.fn("ErrorCooldowns.release")(function* (input: {
      readonly key: string;
      readonly at: DateTime.Utc;
      readonly count: number;
    }) {
      yield* db.delete(noticeCooldowns).where(
        and(
          eq(noticeCooldowns.key, input.key),
          eq(noticeCooldowns.firstAt, millis(input.at)),
          eq(noticeCooldowns.lastAt, millis(input.at)),
          // Nothing counted since the claim: `count` adds to `pending`,
          // so a row another notifier counted meanwhile is kept, and the
          // hourly roll-up says it with what was counted.
          eq(noticeCooldowns.pending, input.count),
        ),
      );
    }, failAs("ErrorCooldowns.release"));

    const list = Effect.gen(function* () {
      const rows = yield* db
        .select({
          key: noticeCooldowns.key,
          firstAt: noticeCooldowns.firstAt,
          lastAt: noticeCooldowns.lastAt,
          seenAt: noticeCooldowns.seenAt,
          pending: noticeCooldowns.pending,
          detail: noticeCooldowns.detail,
        })
        .from(noticeCooldowns)
        .where(eq(noticeCooldowns.checkName, errorsCheck))
        .orderBy(asc(noticeCooldowns.key));
      return (yield* decodeRows(rows)).map(
        (row) =>
          new ErrorEntry({
            key: row.key,
            sample:
              row.detail === null
                ? null
                : Option.getOrNull(decodeSample(row.detail)),
            firstAt: row.firstAt,
            lastAt: row.lastAt,
            seenAt: row.seenAt ?? row.lastAt,
            pending: Math.max(row.pending, 0),
          }),
      );
    }).pipe(
      failAs("ErrorCooldowns.list"),
      Effect.withSpan("ErrorCooldowns.list"),
    );

    const forget = Effect.fn("ErrorCooldowns.forget")(function* (input: {
      readonly keys: ReadonlyArray<string>;
      readonly before: DateTime.Utc;
    }) {
      if (input.keys.length === 0) {
        return;
      }
      yield* db
        .delete(noticeCooldowns)
        .where(
          and(
            eq(noticeCooldowns.checkName, errorsCheck),
            eq(noticeCooldowns.pending, 0),
            sql`coalesce(${noticeCooldowns.seenAt}, ${noticeCooldowns.lastAt}) < ${millis(input.before)}`,
            sql`${noticeCooldowns.key} IN (SELECT value FROM json_each(${JSON.stringify(input.keys)}))`,
          ),
        );
    }, failAs("ErrorCooldowns.forget"));

    return ErrorCooldowns.of({ claim, count, said, release, list, forget });
  }),
);
