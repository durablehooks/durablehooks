/**
 * `Told` on D1, beside the ledger, through Drizzle.
 *
 * Each method is one statement. The lease is taken by an upsert that
 * writes only over a lease that has lapsed, and says whether it wrote; it
 * is given back only by its holder. A tick's decision is one row of
 * `tellings`, its changes JSON in one column, so it is kept whole or not
 * at all. Each change is written as the state it decided, not as a step
 * from the one read, so making it again changes nothing: an event already
 * marked told keeps its moment, and a state is written over whatever is
 * there. Marking an event told counts no revision: no check reads it, and
 * a wrong event is never checked again. A tick's observations are rows of
 * their own, added in one statement whether or not it holds the lease, and
 * a decision names the rows it folded, which its changes delete: deleting
 * them again changes nothing.
 */
import { sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { LedgerError } from "../application/Ledger.ts";
import {
  type Changes,
  type KeptObservation,
  type Telling,
  Told,
} from "../application/Told.ts";
import * as EventIds from "../domain/EventIds.ts";
import type { Observed, Part, ReachState } from "../domain/Reach.ts";
import * as Schedule from "../domain/Schedule.ts";
import type { Trouble } from "../domain/Troubles.ts";
import { LedgerDatabase } from "./LedgerDatabase.ts";
import { reach, troubles } from "./schema.ts";

/** The one lease there is: to tell Slack. */
const lease = "telling";

const failing =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(
      effect,
      (cause) =>
        new LedgerError({
          operation,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    );

const millis = DateTime.toEpochMillis;
const maybeMillis = (at: DateTime.Utc | null) =>
  at === null ? null : millis(at);
const maybeMoment = (value: number | null) =>
  value === null ? null : DateTime.makeUnsafe(value);

const WrongRow = Schema.Struct({
  id: Schema.String,
  scenario: Schema.String,
  finding: Schema.NullOr(Schema.String),
  sentAt: Schema.Number,
});
const decodeWrong = Schema.decodeUnknownSync(Schema.Array(WrongRow));
const Findings = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeFindings = Schema.decodeUnknownSync(Findings);
const encodeFindings = Schema.encodeSync(Findings);

const Moment = Schema.NullOr(Schema.DateTimeUtcFromMillis);

/** A tick's changes, as `tellings.changes` keeps them. */
const ChangesJson = Schema.fromJsonString(
  Schema.Struct({
    told: Schema.Array(Schema.String),
    reach: Schema.Array(
      Schema.Struct({
        part: Schema.Literals(["ingest", "api"]),
        state: Schema.Struct({
          down: Schema.Boolean,
          failing: Schema.Number,
          since: Moment,
          detail: Schema.NullOr(Schema.String),
        }),
      }),
    ),
    troubles: Schema.Array(
      Schema.Struct({
        scenario: Schema.String,
        state: Schema.Struct({
          wrong: Schema.Boolean,
          since: Moment,
          lastWrongAt: Moment,
          wrongs: Schema.Number,
          findings: Schema.Array(Schema.String),
        }),
      }),
    ),
    folded: Schema.Array(Schema.Number),
  }),
);
const encodeChanges = Schema.encodeSync(ChangesJson);
const decodeChanges = Schema.decodeUnknownSync(ChangesJson);
const Posts = Schema.fromJsonString(Schema.Array(Schema.String));
const encodePosts = Schema.encodeSync(Posts);

/** A raw row of `tellings`. */
const TellingRow = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  posts: Posts,
  settled: Schema.Number,
  changes: Schema.String,
  applied: Schema.Unknown,
});
const decodeTellings = Schema.decodeUnknownSync(Schema.Array(TellingRow));

/** A raw row of `observations`. */
const ObservationRow = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  part: Schema.Literals(["ingest", "api"]),
  up: Schema.Unknown,
  detail: Schema.NullOr(Schema.String),
});
const decodeObservations = Schema.decodeUnknownSync(
  Schema.Array(ObservationRow),
);

const toObservation = (row: typeof ObservationRow.Type): KeptObservation => ({
  seq: row.seq,
  part: row.part,
  at: DateTime.makeUnsafe(row.at),
  observation:
    row.up === 1 || row.up === true
      ? { _tag: "Up" }
      : { _tag: "Down", detail: row.detail ?? "" },
});

// Our own rows failing to decode is a broken invariant: a defect.
const toTelling = (row: typeof TellingRow.Type): Telling => ({
  seq: row.seq,
  at: DateTime.makeUnsafe(row.at),
  posts: row.posts,
  settled: row.settled,
  changes: decodeChanges(row.changes),
  applied: row.applied === 1 || row.applied === true,
});

export const layer = Layer.effect(
  Told,
  Effect.gen(function* () {
    const db = yield* LedgerDatabase;

    const takeLease = Effect.fn("Told.takeLease")(function* (
      holder: string,
      now: DateTime.Utc,
      until: DateTime.Utc,
    ) {
      const rows = yield* db
        .all(
          sql`insert into leases (name, holder, until)
            values (${lease}, ${holder}, ${millis(until)})
            on conflict (name) do update set
              holder = excluded.holder, until = excluded.until
            where leases.until <= ${millis(now)}
            returning holder`,
        )
        .pipe(failing("Told.takeLease"));
      return rows.length > 0;
    });

    const releaseLease = Effect.fn("Told.releaseLease")(function* (
      holder: string,
    ) {
      yield* db
        .run(
          sql`update leases set until = 0
            where name = ${lease} and holder = ${holder}`,
        )
        .pipe(failing("Told.releaseLease"));
    });

    const tellings = db
      .all(
        sql`select seq, at, posts, settled, changes, applied
          from tellings order by seq`,
      )
      .pipe(
        failing("Told.tellings"),
        Effect.map((rows) => decodeTellings(rows).map(toTelling)),
        Effect.withSpan("Told.tellings"),
      );

    const record = Effect.fn("Told.record")(function* (
      at: DateTime.Utc,
      posts: ReadonlyArray<string>,
      changes: Changes,
    ) {
      const rows = yield* db
        .all(
          sql`insert into tellings (at, posts, settled, changes, applied)
            values (${millis(at)}, ${encodePosts(posts)}, 0, ${encodeChanges(changes)}, 0)
            returning seq, at, posts, settled, changes, applied`,
        )
        .pipe(failing("Told.record"));
      const [row] = decodeTellings(rows);
      if (row === undefined) {
        return yield* Effect.die(new Error("a telling was not kept"));
      }
      return toTelling(row);
    });

    const applied = Effect.fn("Told.applied")(function* (seq: number) {
      yield* db
        .run(sql`update tellings set applied = 1 where seq = ${seq}`)
        .pipe(failing("Told.applied"));
    });

    const settled = Effect.fn("Told.settled")(function* (
      seq: number,
      count: number,
    ) {
      yield* db
        .run(sql`update tellings set settled = ${count} where seq = ${seq}`)
        .pipe(failing("Told.settled"));
    });

    const forgetDone = db
      .run(
        sql`delete from tellings
          where applied = 1 and settled >= json_array_length(posts)`,
      )
      .pipe(
        failing("Told.forgetDone"),
        Effect.asVoid,
        Effect.withSpan("Told.forgetDone"),
      );

    const untold = Effect.fn("Told.untold")(function* (limit: number) {
      const rows = yield* db
        .all(
          sql`select id, scenario, finding, sent_at as sentAt
            from events indexed by events_untold
            where verdict = 'wrong' and wrong_told_at is null
            order by id limit ${limit}`,
        )
        .pipe(failing("Told.untold"));
      return decodeWrong(rows).map((row) => ({
        id: row.id,
        scenario: row.scenario,
        finding: row.finding,
        sentAt: DateTime.makeUnsafe(row.sentAt),
      }));
    });

    const hasUntold = Effect.fn("Told.hasUntold")(function* (scenario: string) {
      // By `events_untold`: only the untold wrong events, to the first of
      // this scenario's.
      const rows = yield* db
        .all(
          sql`select 1 as found from events indexed by events_untold
            where verdict = 'wrong' and wrong_told_at is null
              and scenario = ${scenario}
            limit 1`,
        )
        .pipe(failing("Told.hasUntold"));
      return rows.length > 0;
    });

    const markTold = Effect.fn("Told.markTold")(function* (
      ids: ReadonlyArray<string>,
      at: DateTime.Utc,
    ) {
      if (ids.length === 0) {
        return;
      }
      // The list as one JSON value: D1 binds at most 100 values.
      yield* db
        .run(
          sql`update events set wrong_told_at = ${millis(at)}
            where id in (select value from json_each(${JSON.stringify(ids)}))
              and wrong_told_at is null`,
        )
        .pipe(failing("Told.markTold"));
    });

    const observe = Effect.fn("Told.observe")(function* (
      observed: ReadonlyArray<Observed>,
    ) {
      if (observed.length === 0) {
        return;
      }
      // A row per part: a handful of values, well within D1's 100.
      const rows = observed.map(
        ({ part, at, observation }) =>
          sql`(${millis(at)}, ${part}, ${observation._tag === "Up" ? 1 : 0}, ${observation._tag === "Down" ? observation.detail : null})`,
      );
      yield* db
        .run(
          sql`insert into observations (at, part, up, detail)
            values ${sql.join(rows, sql`, `)}`,
        )
        .pipe(failing("Told.observe"));
    });

    const observationsOf = Effect.fn("Told.observations")(function* (
      limit: number,
    ) {
      const rows = yield* db
        .all(
          sql`select seq, at, part, up, detail from observations
            order by at, seq limit ${limit}`,
        )
        .pipe(failing("Told.observations"));
      return decodeObservations(rows).map(toObservation);
    });

    const forgetObservations = Effect.fn("Told.forgetObservations")(function* (
      seqs: ReadonlyArray<number>,
    ) {
      if (seqs.length === 0) {
        return;
      }
      // The list as one JSON value: D1 binds at most 100 values.
      yield* db
        .run(
          sql`delete from observations
            where seq in (select value from json_each(${JSON.stringify(seqs)}))`,
        )
        .pipe(failing("Told.forgetObservations"));
    });

    const reachOf = db
      .select()
      .from(reach)
      .pipe(
        failing("Told.reach"),
        Effect.map(
          (rows) =>
            new Map(
              rows.map((row): [Part, ReachState] => [
                row.part as Part,
                {
                  down: row.down,
                  failing: row.failing,
                  since: maybeMoment(row.since),
                  detail: row.detail,
                },
              ]),
            ),
        ),
      );

    const writeReach = Effect.fn("Told.writeReach")(function* (
      part: Part,
      state: ReachState,
    ) {
      yield* db
        .run(
          sql`insert into reach (part, down, failing, since, detail, revision)
            values (${part}, ${state.down ? 1 : 0}, ${state.failing}, ${maybeMillis(state.since)}, ${state.detail}, 1)
            on conflict (part) do update set
              down = excluded.down, failing = excluded.failing, since = excluded.since,
              detail = excluded.detail, revision = reach.revision + 1`,
        )
        .pipe(failing("Told.writeReach"));
    });

    const troublesOf = db
      .select()
      .from(troubles)
      .pipe(
        failing("Told.troubles"),
        Effect.map(
          (rows) =>
            new Map(
              rows.map((row): [string, Trouble] => [
                row.scenario,
                {
                  wrong: row.wrong,
                  since: maybeMoment(row.since),
                  lastWrongAt: maybeMoment(row.lastWrongAt),
                  wrongs: row.wrongs,
                  findings: decodeFindings(row.findings),
                },
              ]),
            ),
        ),
      );

    const writeTrouble = Effect.fn("Told.writeTrouble")(function* (
      scenario: string,
      trouble: Trouble,
    ) {
      yield* db
        .run(
          sql`insert into troubles (scenario, wrong, since, last_wrong_at, wrongs, findings, revision)
            values (${scenario}, ${trouble.wrong ? 1 : 0}, ${maybeMillis(trouble.since)}, ${maybeMillis(trouble.lastWrongAt)},
              ${trouble.wrongs}, ${encodeFindings(trouble.findings)}, 1)
            on conflict (scenario) do update set
              wrong = excluded.wrong, since = excluded.since, last_wrong_at = excluded.last_wrong_at,
              wrongs = excluded.wrongs, findings = excluded.findings, revision = troubles.revision + 1`,
        )
        .pipe(failing("Told.writeTrouble"));
    });

    const rightSince = Effect.fn("Told.rightSince")(function* (
      scenario: string,
      from: DateTime.Utc,
    ) {
      // By `events_scenario`: the scenario's events from that minute on,
      // to the first that came out right.
      const rows = yield* db
        .all(
          sql`select 1 as found from events indexed by events_scenario
            where scenario = ${scenario} and id >= ${EventIds.before(Schedule.minuteOf(from))}
              and sent_at >= ${millis(from)} and verdict = 'right'
            limit 1`,
        )
        .pipe(failing("Told.rightSince"));
      return rows.length > 0;
    });

    return Told.of({
      takeLease,
      releaseLease,
      tellings,
      record,
      applied,
      settled,
      forgetDone,
      untold,
      hasUntold,
      markTold,
      observe,
      observations: observationsOf,
      forgetObservations,
      reach: reachOf,
      writeReach,
      troubles: troublesOf,
      writeTrouble,
      rightSince,
    });
  }),
);
