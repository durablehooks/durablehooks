/**
 * `Ledger` on D1, through Drizzle.
 *
 * D1 binds at most 100 values to a statement and holds no transaction, so
 * a write of many rows is one statement with one bound value: the rows as
 * a JSON array, unpacked by SQLite's `json_each`. A tick then costs a
 * handful of statements whatever it sends or checks, which matters as much
 * as its fetches: an invocation on the free plan may make only 50.
 *
 * With no transaction, what must happen with a write happens in its
 * statement: an arrival advances its event, and a deleted event takes its
 * arrivals, by triggers (`migrations/*_ledger_triggers`), which SQLite runs
 * inside the statement that fires them.
 */
import {
  CanaryEventId,
  CanaryEventSummary,
  CanaryStep,
  CanaryVerdict,
} from "@durablehooks/api/Canary";
import { and, asc, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  type Checked,
  type EventsQuery,
  type HourCount,
  Ledger,
  LedgerError,
  type NewEvent,
  type Sending,
  type StoredEvent,
} from "../application/Ledger.ts";
import { Arrival, ArrivedSignaturesFromJson } from "../domain/Arrival.ts";
import { PlanFromJson } from "../domain/Plan.ts";
import { SaidFromJson } from "../domain/Said.ts";
import { LedgerDatabase } from "./LedgerDatabase.ts";
import { arrivals, events, heartbeat } from "./schema.ts";

const StepsFromJson = Schema.fromJsonString(
  Schema.toCodecJson(Schema.Array(CanaryStep)),
);
const IdsFromJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodePlan = Schema.encodeSync(PlanFromJson);
const encodeSaid = Schema.encodeSync(SaidFromJson);
const encodeSteps = Schema.encodeSync(StepsFromJson);
const decodePlan = Schema.decodeUnknownSync(PlanFromJson);
const decodeSaid = Schema.decodeUnknownSync(SaidFromJson);
const decodeSteps = Schema.decodeUnknownSync(StepsFromJson);
const decodeIds = Schema.decodeUnknownSync(IdsFromJson);
const encodeSignatures = Schema.encodeSync(ArrivedSignaturesFromJson);
const decodeSignatures = Schema.decodeUnknownSync(ArrivedSignaturesFromJson);
const decodeVerdict = Schema.decodeUnknownSync(CanaryVerdict);
const decodeId = Schema.decodeUnknownSync(CanaryEventId);
const decodeAnswer = Schema.decodeUnknownSync(
  Schema.NullOr(Schema.Literals(["read", "malformed", "unreadable"])),
);

/** A failed statement, as the ledger's error. */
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
const moment = (value: number) => DateTime.makeUnsafe(value);
const maybeMoment = (value: number | null) =>
  value === null ? null : moment(value);

/** The heartbeat's rows that say why a scenario is not sent: `note:<scenario>`. */
const notePrefix = "note:";

type EventRow = typeof events.$inferSelect;
type ArrivalRow = typeof arrivals.$inferSelect;

// Our own rows failing to decode is a broken invariant: a defect.
const toEvent = (row: EventRow): StoredEvent => ({
  id: decodeId(row.id),
  revision: row.revision,
  scenario: row.scenario,
  sentAt: moment(row.sentAt),
  deadline: moment(row.deadline),
  plan: decodePlan(row.plan),
  ingestStatus: row.ingestStatus,
  ingestError: row.ingestError,
  ingestAnswer: decodeAnswer(row.ingestAnswer),
  requestId: row.requestId,
  deliveryIds: row.deliveryIds === null ? null : decodeIds(row.deliveryIds),
  replayedAt: maybeMoment(row.replayedAt),
  replayClaimedAt: maybeMoment(row.replayClaimedAt),
  replayError: row.replayError,
  said: row.said === null ? null : decodeSaid(row.said),
  verdict: decodeVerdict(row.verdict),
  finding: row.finding,
  steps: row.steps === null ? null : decodeSteps(row.steps),
  checkedAt: maybeMoment(row.checkedAt),
});

const toArrival = (row: ArrivalRow): Arrival =>
  new Arrival({
    receiver: row.receiver,
    deliveryId: row.deliveryId === "" ? null : row.deliveryId,
    requestId: row.requestId,
    attempt: row.attempt === 0 ? null : row.attempt,
    arrivedAt: moment(row.arrivedAt),
    bodyHash: row.bodyHash,
    signatureOk: row.signatureOk,
    missingHeaders: decodeIds(row.missingHeaders),
    hopArrived: row.hopArrived,
    answeredStatus: row.answeredStatus,
    answeredDelaySeconds: row.answeredDelaySeconds,
    repeats: row.repeats,
    ...(row.signatures === null
      ? {}
      : { signatures: decodeSignatures(row.signatures) }),
  });

/** An event about to be sent, as a row of a JSON array to bind. */
const eventJson = (row: NewEvent) => ({
  id: row.id,
  scenario: row.scenario,
  sentAt: millis(row.sentAt),
  deadline: millis(row.deadline),
  plan: encodePlan(row.plan),
});

/** A list in pieces small enough to bind: D1 binds at most 100 values. */
const chunks = <A>(items: ReadonlyArray<A>, size = 90): Array<Array<A>> => {
  const out: Array<Array<A>> = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
};

const Timing = Schema.Struct({
  count: Schema.Number,
  median: Schema.NullOr(Schema.Number),
  p99: Schema.NullOr(Schema.Number),
});
const Ids = Schema.Array(Schema.Struct({ id: Schema.String }));
const decodeIdRows = Schema.decodeUnknownSync(Ids);
const WindowRow = Schema.Struct({
  scenario: Schema.String,
  hour: Schema.Number,
  verdict: CanaryVerdict,
  count: Schema.Number,
  repeats: Schema.NullOr(Schema.Number),
});

export const layer = Layer.effect(
  Ledger,
  Effect.gen(function* () {
    const db = yield* LedgerDatabase;

    const existing = Effect.fn("Ledger.existing")(function* (
      ids: ReadonlyArray<CanaryEventId>,
    ) {
      const found = new Set<string>();
      for (const chunk of chunks(ids)) {
        const rows = yield* db
          .all(
            sql`select id from events where id in (select value from json_each(${JSON.stringify(chunk)}))`,
          )
          .pipe(failing("Ledger.existing"));
        for (const row of decodeIdRows(rows)) {
          found.add(row.id);
        }
      }
      return found;
    });

    const insert = Effect.fn("Ledger.insert")(function* (
      rows: ReadonlyArray<NewEvent>,
    ) {
      if (rows.length === 0) {
        return new Set<string>();
      }
      const json = JSON.stringify(rows.map(eventJson));
      // A row another tick kept first is skipped, and not returned.
      const kept = yield* db
        .all(
          sql`insert into events (id, scenario, sent_at, deadline, plan, verdict, next_check_at, repeats)
            select value ->> 'id', value ->> 'scenario', value ->> 'sentAt', value ->> 'deadline', value ->> 'plan', 'open', value ->> 'sentAt', 0
            from json_each(${json}) where true
            on conflict (id) do nothing
            returning id`,
        )
        .pipe(failing("Ledger.insert"));
      return new Set(decodeIdRows(kept).map((row) => row.id));
    });

    const recordSends = Effect.fn("Ledger.recordSends")(function* (
      sends: ReadonlyArray<Sending>,
    ) {
      if (sends.length === 0) {
        return;
      }
      const json = JSON.stringify(
        sends.map((send) => ({
          id: send.id,
          sentAt: millis(send.sentAt),
          status: send.ingestStatus,
          error: send.ingestError,
          answer: send.ingestAnswer,
          requestId: send.requestId,
          deliveryIds:
            send.deliveryIds === null ? null : JSON.stringify(send.deliveryIds),
        })),
      );
      // An answer a check reads: one that came out right without it (from
      // its attempts) is opened again and due at once, so the answer is
      // judged. One that came out wrong stays wrong.
      yield* db
        .run(
          sql`update events set
              ingest_status = sent.value ->> 'status',
              ingest_error = sent.value ->> 'error',
              ingest_answer = sent.value ->> 'answer',
              request_id = sent.value ->> 'requestId',
              delivery_ids = sent.value ->> 'deliveryIds',
              revision = events.revision + 1,
              next_check_at = case events.verdict when 'right' then events.sent_at else events.next_check_at end,
              verdict = case events.verdict when 'right' then 'open' else events.verdict end
            from json_each(${json}) as sent
            where events.id = sent.value ->> 'id'
              and events.sent_at = sent.value ->> 'sentAt'`,
        )
        .pipe(failing("Ledger.recordSends"));
    });

    const forget = Effect.fn("Ledger.forget")(function* (
      rows: ReadonlyArray<{
        readonly id: CanaryEventId;
        readonly sentAt: DateTime.Utc;
      }>,
    ) {
      for (const chunk of chunks(rows)) {
        const json = JSON.stringify(
          chunk.map((row) => ({ id: row.id, sentAt: millis(row.sentAt) })),
        );
        yield* db
          .run(
            sql`delete from events
              where id in (select value ->> 'id' from json_each(${json}))
                and sent_at = (select value ->> 'sentAt' from json_each(${json}) where value ->> 'id' = events.id)
                and ingest_status is null
                and not exists (select 1 from arrivals where arrivals.event_id = events.id)`,
          )
          .pipe(failing("Ledger.forget"));
      }
    });

    const find = Effect.fn("Ledger.find")(function* (id: CanaryEventId) {
      const rows = yield* db
        .select()
        .from(events)
        .where(eq(events.id, id))
        .limit(1)
        .pipe(failing("Ledger.find"));
      return Option.map(Option.fromNullishOr(rows[0]), toEvent);
    });

    const arrive = Effect.fn("Ledger.arrive")(function* (
      id: CanaryEventId,
      arrival: Arrival,
    ) {
      const at = millis(arrival.arrivedAt);
      // One statement: kept only while its event is (one pruned meanwhile
      // leaves no row that nothing would ever delete), and its event
      // advanced with it, by the triggers on `arrivals`. So no check is
      // saved between the two, and neither is kept without the other.
      yield* db
        .run(
          sql`insert into arrivals (event_id, receiver, delivery_id, attempt, request_id, arrived_at, body_hash,
              signature_ok, missing_headers, hop_arrived, answered_status, answered_delay_seconds, repeats, signatures)
            select ${id}, ${arrival.receiver}, ${arrival.deliveryId ?? ""}, ${arrival.attempt ?? 0},
              ${arrival.requestId}, ${at}, ${arrival.bodyHash}, ${arrival.signatureOk ? 1 : 0},
              ${JSON.stringify(arrival.missingHeaders)}, ${arrival.hopArrived ? 1 : 0},
              ${arrival.answeredStatus}, ${arrival.answeredDelaySeconds}, 0,
              ${arrival.signatures === undefined ? null : encodeSignatures(arrival.signatures)}
            where exists (select 1 from events where id = ${id})
            on conflict (event_id, receiver, delivery_id, attempt) do update set repeats = arrivals.repeats + 1`,
        )
        .pipe(failing("Ledger.arrive"));
    });

    const arrivalsOf = Effect.fn("Ledger.arrivals")(function* (
      ids: ReadonlyArray<CanaryEventId>,
    ) {
      const byEvent = new Map<string, Array<Arrival>>();
      for (const chunk of chunks(ids)) {
        const rows = yield* db
          .select()
          .from(arrivals)
          .where(inArray(arrivals.eventId, chunk))
          .pipe(failing("Ledger.arrivals"));
        for (const row of rows) {
          const list = byEvent.get(row.eventId) ?? [];
          list.push(toArrival(row));
          byEvent.set(row.eventId, list);
        }
      }
      return byEvent;
    });

    const due = Effect.fn("Ledger.due")(function* (
      now: DateTime.Utc,
      limit: number,
    ) {
      const rows = yield* db
        .select()
        .from(events)
        .where(
          and(eq(events.verdict, "open"), lte(events.nextCheckAt, millis(now))),
        )
        .orderBy(asc(events.nextCheckAt))
        .limit(limit)
        .pipe(failing("Ledger.due"));
      return rows.map(toEvent);
    });

    const claimReplay = Effect.fn("Ledger.claimReplay")(function* (input: {
      readonly id: CanaryEventId;
      readonly sentAt: DateTime.Utc;
      readonly revision: number;
      readonly at: DateTime.Utc;
    }) {
      const rows = yield* db
        .all(
          sql`update events set replay_claimed_at = ${millis(input.at)}, revision = revision + 1
            where id = ${input.id} and sent_at = ${millis(input.sentAt)} and revision = ${input.revision}
              and verdict = 'open' and replay_claimed_at is null and replayed_at is null and replay_error is null
            returning revision`,
        )
        .pipe(failing("Ledger.claimReplay"));
      const [won] = Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ revision: Schema.Number })),
      )(rows);
      return Option.map(Option.fromNullishOr(won), (row) => row.revision);
    });

    const save = Effect.fn("Ledger.save")(function* (
      checks: ReadonlyArray<Checked>,
    ) {
      // A few at a time: each carries its steps, and a statement has a
      // size limit of its own.
      for (const chunk of chunks(checks, 25)) {
        const json = JSON.stringify(
          chunk.map((checked) => ({
            id: checked.id,
            sentAt: millis(checked.sentAt),
            revision: checked.revision,
            verdict: checked.verdict,
            finding: checked.finding,
            steps: encodeSteps(checked.steps),
            checkedAt: millis(checked.checkedAt),
            nextCheckAt: millis(checked.nextCheckAt),
            said: checked.said === null ? null : encodeSaid(checked.said),
            replayedAt:
              checked.replayedAt === null ? null : millis(checked.replayedAt),
            replayError: checked.replayError,
            firstAttemptMillis: checked.firstAttemptMillis,
            repeats: checked.repeats,
          })),
        );
        // `current`: the event is as the check read it. Every expression
        // reads the row as it was before this statement, so they agree.
        const current = `(events.verdict = 'open' and events.revision = (checked.value ->> 'revision'))`;
        // What the check learnt of the replay, kept whatever else changed:
        // an outcome where none is kept. A claim is never given back.
        const fillsReplayedAt = `(events.replayed_at is null and checked.value ->> 'replayedAt' is not null)`;
        const fillsReplayError = `(events.replay_error is null and checked.value ->> 'replayError' is not null)`;
        const changesReplay = `(${fillsReplayedAt} or ${fillsReplayError})`;
        // The API's account, kept where it is newer than the one kept.
        const changesSaid = `(checked.value ->> 'said' is not null and (events.said is null or (checked.value ->> 'said') ->> 'readAt' > events.said ->> 'readAt'))`;
        // Either is a change a check reads: a check that read the event
        // without it must not be saved over it.
        const changesRead = `(${changesReplay} or ${changesSaid})`;
        // Anything a check reads, written to an event that came out right
        // without it, opens it again, due at once, so it is judged.
        const reopens = `(events.verdict = 'right' and ${changesRead})`;
        const ifCurrent = (column: string, field: string) =>
          sql.raw(
            `case when ${current} then checked.value ->> '${field}' else events.${column} end`,
          );
        yield* db
          .run(
            sql`update events set
                verdict = ${sql.raw(
                  `case when ${current} then checked.value ->> 'verdict'
                    when ${reopens} then 'open'
                    else events.verdict end`,
                )},
                finding = ${ifCurrent("finding", "finding")},
                steps = ${ifCurrent("steps", "steps")},
                checked_at = ${ifCurrent("checked_at", "checkedAt")},
                next_check_at = ${sql.raw(
                  `case when ${current} then checked.value ->> 'nextCheckAt'
                    when ${changesRead} and events.verdict = 'open' then min(events.next_check_at, checked.value ->> 'checkedAt')
                    when ${reopens} then checked.value ->> 'checkedAt'
                    else events.next_check_at end`,
                )},
                first_attempt_millis = ${ifCurrent("first_attempt_millis", "firstAttemptMillis")},
                repeats = ${ifCurrent("repeats", "repeats")},
                revision = ${sql.raw(
                  `case when ${current} or ${changesRead} then events.revision + 1 else events.revision end`,
                )},
                said = case
                  when checked.value ->> 'said' is null then events.said
                  when events.said is null then checked.value ->> 'said'
                  when (checked.value ->> 'said') ->> 'readAt' > events.said ->> 'readAt' then checked.value ->> 'said'
                  else events.said end,
                replayed_at = coalesce(events.replayed_at, checked.value ->> 'replayedAt'),
                replay_error = coalesce(events.replay_error, checked.value ->> 'replayError')
              from json_each(${json}) as checked
              where events.id = checked.value ->> 'id'
                and events.sent_at = checked.value ->> 'sentAt'`,
          )
          .pipe(failing("Ledger.save"));
      }
    });

    const window = Effect.fn("Ledger.window")(function* (
      from: DateTime.Utc,
      until: DateTime.Utc,
    ) {
      const range = sql`sent_at >= ${millis(from)} and sent_at < ${millis(until)}`;
      const rows = yield* db
        .all(
          sql`select scenario, (sent_at / 3600000) * 3600000 as hour, verdict, count(*) as count, sum(repeats) as repeats
            from events indexed by events_window
            where ${range}
            group by scenario, hour, verdict`,
        )
        .pipe(failing("Ledger.window"));
      const counts: Array<HourCount> = Schema.decodeUnknownSync(
        Schema.Array(WindowRow),
      )(rows).map((row) => ({
        scenario: row.scenario,
        hour: moment(row.hour),
        verdict: row.verdict,
        count: row.count,
        repeats: row.repeats ?? 0,
      }));

      // The count and both ranks in one statement, so they are of one
      // moment: a check saved between them cannot skew a rank.
      const [timing] = Schema.decodeUnknownSync(Schema.Array(Timing))(
        yield* db
          .all(
            sql`with timed as (
                select first_attempt_millis as value,
                  row_number() over (order by first_attempt_millis) - 1 as rank,
                  count(*) over () as count
                from events indexed by events_window
                where ${range} and first_attempt_millis is not null
              )
              select count(*) as count,
                (select value from timed where rank = (count - 1) / 2) as median,
                (select value from timed where rank = min(count - 1, (count * 99 + 99) / 100 - 1)) as p99
              from timed`,
          )
          .pipe(failing("Ledger.window")),
      );
      if (timing === undefined || timing.count === 0) {
        return { counts, firstAttemptMillis: null };
      }
      const median = timing.median ?? 0;
      const p99 = timing.p99 ?? 0;
      return {
        counts,
        firstAttemptMillis: { median, p99 },
      };
    });

    const list = Effect.fn("Ledger.list")(function* (query: EventsQuery) {
      const rows = yield* db
        .select({
          id: events.id,
          scenario: events.scenario,
          sentAt: events.sentAt,
          verdict: events.verdict,
          finding: events.finding,
        })
        .from(events)
        .where(
          and(
            query.before === undefined
              ? undefined
              : lt(events.id, query.before),
            query.scenario === undefined
              ? undefined
              : eq(events.scenario, query.scenario),
            query.verdict === undefined
              ? undefined
              : eq(events.verdict, query.verdict),
          ),
        )
        .orderBy(desc(events.id))
        .limit(query.limit + 1)
        .pipe(failing("Ledger.list"));
      return {
        events: rows.slice(0, query.limit).map(
          (row) =>
            new CanaryEventSummary({
              id: decodeId(row.id),
              scenario: row.scenario,
              sentAt: moment(row.sentAt),
              verdict: decodeVerdict(row.verdict),
              finding: row.finding,
            }),
        ),
        more: rows.length > query.limit,
      };
    });

    const prune = Effect.fn("Ledger.prune")(function* (input: {
      readonly rightBefore: string;
      readonly wrongBefore: string;
      readonly limit: number;
    }) {
      // One statement: what it picks is what it deletes, so an event
      // opened again by an arrival meanwhile is not, and its arrivals go
      // with it (`events_take_arrivals`).
      const rows = yield* db
        .all(
          sql`delete from events
            where id in (select id from events indexed by events_verdict where verdict = 'right' and id < ${input.rightBefore} order by id limit ${input.limit})
              or id in (select id from events indexed by events_verdict where verdict = 'wrong' and id < ${input.wrongBefore} order by id limit ${input.limit})
            returning id`,
        )
        .pipe(failing("Ledger.prune"));
      return decodeIdRows(rows).length;
    });

    const beat = Effect.fn("Ledger.beat")(function* (
      which: "sent" | "checked",
      at: DateTime.Utc,
    ) {
      yield* db
        .insert(heartbeat)
        .values({ name: which, at: millis(at) })
        .onConflictDoUpdate({
          target: heartbeat.name,
          set: { at: millis(at) },
        })
        .pipe(failing("Ledger.beat"));
    });

    const note = Effect.fn("Ledger.note")(function* (
      scenarios: ReadonlyArray<string>,
      text: string | null,
      at: DateTime.Utc,
    ) {
      if (scenarios.length === 0) {
        return;
      }
      yield* db
        .insert(heartbeat)
        .values(
          scenarios.map((scenario) => ({
            name: `${notePrefix}${scenario}`,
            at: millis(at),
            note: text,
          })),
        )
        .onConflictDoUpdate({
          target: heartbeat.name,
          set: { at: millis(at), note: sql`excluded.note` },
        })
        .pipe(failing("Ledger.note"));
    });

    const heartbeatOf = db
      .select()
      .from(heartbeat)
      .pipe(
        failing("Ledger.heartbeat"),
        Effect.map((rows) => {
          const at = (name: string) =>
            maybeMoment(rows.find((row) => row.name === name)?.at ?? null);
          const notes = new Map<string, string>();
          for (const row of rows) {
            if (row.name.startsWith(notePrefix) && row.note !== null) {
              notes.set(row.name.slice(notePrefix.length), row.note);
            }
          }
          return {
            lastSentAt: at("sent"),
            lastCheckedAt: at("checked"),
            notes,
          };
        }),
      );

    return Ledger.of({
      existing,
      insert,
      recordSends,
      forget,
      find,
      arrive,
      arrivals: arrivalsOf,
      due,
      claimReplay,
      save,
      window,
      list,
      prune,
      beat,
      note,
      heartbeat: heartbeatOf,
    });
  }),
);
