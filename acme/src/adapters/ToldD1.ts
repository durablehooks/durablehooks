/**
 * `Told` on D1, beside the ledger, through Drizzle.
 *
 * As the ledger's are, each write that decides something is one
 * conditional statement: a claim of wrong events is an update of those
 * not yet told, returning what it changed; a state is an upsert made only
 * over the revision it was read at, returning what it wrote. Marking an
 * event told counts no revision: no check reads it, and a wrong event is
 * never checked again.
 */
import { sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { LedgerError } from "../application/Ledger.ts";
import { type Read, Told } from "../application/Told.ts";
import * as EventIds from "../domain/EventIds.ts";
import type { Part, ReachState } from "../domain/Reach.ts";
import * as Schedule from "../domain/Schedule.ts";
import type { Trouble } from "../domain/Troubles.ts";
import { LedgerDatabase } from "./LedgerDatabase.ts";
import { reach, troubles } from "./schema.ts";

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
const decodeBoolean = (value: unknown): boolean =>
  value === 1 || value === true;

type ReachRow = typeof reach.$inferSelect;
type TroubleRow = typeof troubles.$inferSelect;

// Our own rows failing to decode is a broken invariant: a defect.
const toReach = (row: ReachRow): Read<ReachState> => ({
  state: {
    down: row.down,
    failing: row.failing,
    since: maybeMoment(row.since),
    detail: row.detail,
  },
  revision: row.revision,
});

const toTrouble = (row: TroubleRow): Read<Trouble> => ({
  state: {
    wrong: row.wrong,
    since: maybeMoment(row.since),
    lastWrongAt: maybeMoment(row.lastWrongAt),
    wrongs: row.wrongs,
    findings: decodeFindings(row.findings),
  },
  revision: row.revision,
});

/** A raw row of `reach`, as `returning *` gives it. */
const RawReach = Schema.Struct({
  part: Schema.String,
  down: Schema.Unknown,
  failing: Schema.Number,
  since: Schema.NullOr(Schema.Number),
  detail: Schema.NullOr(Schema.String),
  revision: Schema.Number,
});

/** A raw row of `troubles`, as `returning *` gives it. */
const RawTrouble = Schema.Struct({
  scenario: Schema.String,
  wrong: Schema.Unknown,
  since: Schema.NullOr(Schema.Number),
  last_wrong_at: Schema.NullOr(Schema.Number),
  wrongs: Schema.Number,
  findings: Schema.String,
  revision: Schema.Number,
});

export const layer = Layer.effect(
  Told,
  Effect.gen(function* () {
    const db = yield* LedgerDatabase;

    const claimWrong = Effect.fn("Told.claimWrong")(function* (
      at: DateTime.Utc,
      limit: number,
    ) {
      // One statement: what it picks is what it marks, and an event
      // another tick marked first is not picked.
      const rows = yield* db
        .all(
          sql`update events set wrong_told_at = ${millis(at)}
            where id in (
              select id from events indexed by events_untold
              where verdict = 'wrong' and wrong_told_at is null
              order by id limit ${limit}
            )
            and wrong_told_at is null
            returning id, scenario, finding, sent_at as sentAt`,
        )
        .pipe(failing("Told.claimWrong"));
      return decodeWrong(rows)
        .map((row) => ({
          id: row.id,
          scenario: row.scenario,
          finding: row.finding,
          sentAt: DateTime.makeUnsafe(row.sentAt),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    });

    const releaseWrong = Effect.fn("Told.releaseWrong")(function* (
      ids: ReadonlyArray<string>,
      at: DateTime.Utc,
    ) {
      if (ids.length === 0) {
        return;
      }
      yield* db
        .run(
          sql`update events set wrong_told_at = null
            where id in (select value from json_each(${JSON.stringify(ids)}))
              and wrong_told_at = ${millis(at)}`,
        )
        .pipe(failing("Told.releaseWrong"));
    });

    const reachOf = db
      .select()
      .from(reach)
      .pipe(
        failing("Told.reach"),
        Effect.map(
          (rows) =>
            new Map(rows.map((row) => [row.part as Part, toReach(row)])),
        ),
      );

    const writeReach = Effect.fn("Told.writeReach")(function* (
      part: Part,
      state: ReachState,
      revision: number | null,
    ) {
      const rows = yield* db
        .all(
          sql`insert into reach (part, down, failing, since, detail, revision)
            values (${part}, ${state.down ? 1 : 0}, ${state.failing}, ${maybeMillis(state.since)}, ${state.detail}, 1)
            on conflict (part) do update set
              down = excluded.down, failing = excluded.failing, since = excluded.since,
              detail = excluded.detail, revision = reach.revision + 1
            where reach.revision = ${revision ?? -1}
            returning *`,
        )
        .pipe(failing("Told.writeReach"));
      const [row] = Schema.decodeUnknownSync(Schema.Array(RawReach))(rows);
      return row === undefined
        ? null
        : toReach({ ...row, down: decodeBoolean(row.down) });
    });

    const troublesOf = db
      .select()
      .from(troubles)
      .pipe(
        failing("Told.troubles"),
        Effect.map(
          (rows) => new Map(rows.map((row) => [row.scenario, toTrouble(row)])),
        ),
      );

    const writeTrouble = Effect.fn("Told.writeTrouble")(function* (
      scenario: string,
      trouble: Trouble,
      revision: number | null,
    ) {
      const rows = yield* db
        .all(
          sql`insert into troubles (scenario, wrong, since, last_wrong_at, wrongs, findings, revision)
            values (${scenario}, ${trouble.wrong ? 1 : 0}, ${maybeMillis(trouble.since)}, ${maybeMillis(trouble.lastWrongAt)},
              ${trouble.wrongs}, ${encodeFindings(trouble.findings)}, 1)
            on conflict (scenario) do update set
              wrong = excluded.wrong, since = excluded.since, last_wrong_at = excluded.last_wrong_at,
              wrongs = excluded.wrongs, findings = excluded.findings, revision = troubles.revision + 1
            where troubles.revision = ${revision ?? -1}
            returning *`,
        )
        .pipe(failing("Told.writeTrouble"));
      const [row] = Schema.decodeUnknownSync(Schema.Array(RawTrouble))(rows);
      return row === undefined
        ? null
        : toTrouble({
            scenario: row.scenario,
            wrong: decodeBoolean(row.wrong),
            since: row.since,
            lastWrongAt: row.last_wrong_at,
            wrongs: row.wrongs,
            findings: row.findings,
            revision: row.revision,
          });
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
      claimWrong,
      releaseWrong,
      reach: reachOf,
      writeReach,
      troubles: troublesOf,
      writeTrouble,
      rightSince,
    });
  }),
);
