/**
 * `Ledger` on D1, through Drizzle.
 *
 * D1 binds at most 100 values to a statement and holds no transaction, so
 * a write of many rows is one statement with one bound value: the rows as
 * a JSON array, unpacked by SQLite's `json_each`. A tick then costs a
 * handful of statements whatever it sends or checks, which matters as much
 * as its fetches: an invocation on the free plan may make only 50.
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
import { Arrival } from "../domain/Arrival.ts";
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
const decodeVerdict = Schema.decodeUnknownSync(CanaryVerdict);
const decodeId = Schema.decodeUnknownSync(CanaryEventId);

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

type EventRow = typeof events.$inferSelect;
type ArrivalRow = typeof arrivals.$inferSelect;

// Our own rows failing to decode is a broken invariant: a defect.
const toEvent = (row: EventRow): StoredEvent => ({
  id: decodeId(row.id),
  scenario: row.scenario,
  sentAt: moment(row.sentAt),
  deadline: moment(row.deadline),
  plan: decodePlan(row.plan),
  ingestStatus: row.ingestStatus,
  ingestError: row.ingestError,
  requestId: row.requestId,
  deliveryIds: row.deliveryIds === null ? null : decodeIds(row.deliveryIds),
  replayedAt: maybeMoment(row.replayedAt),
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
  });

/** A list in pieces small enough to bind: D1 binds at most 100 values. */
const chunks = <A>(items: ReadonlyArray<A>, size = 90): Array<Array<A>> => {
  const out: Array<Array<A>> = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
};

const Count = Schema.Struct({ count: Schema.Number });
const Value = Schema.Struct({ value: Schema.Number });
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
          .select({ id: events.id })
          .from(events)
          .where(inArray(events.id, chunk))
          .pipe(failing("Ledger.existing"));
        for (const row of rows) {
          found.add(row.id);
        }
      }
      return found;
    });

    const insert = Effect.fn("Ledger.insert")(function* (
      rows: ReadonlyArray<NewEvent>,
    ) {
      if (rows.length === 0) {
        return;
      }
      const json = JSON.stringify(
        rows.map((row) => ({
          id: row.id,
          scenario: row.scenario,
          sentAt: millis(row.sentAt),
          deadline: millis(row.deadline),
          plan: encodePlan(row.plan),
          nextCheckAt: millis(row.sentAt),
        })),
      );
      yield* db
        .run(
          sql`insert into events (id, scenario, sent_at, deadline, plan, verdict, next_check_at, repeats)
            select value ->> 'id', value ->> 'scenario', value ->> 'sentAt', value ->> 'deadline', value ->> 'plan', 'open', value ->> 'nextCheckAt', 0
            from json_each(${json}) where true
            on conflict (id) do nothing`,
        )
        .pipe(failing("Ledger.insert"));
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
          status: send.ingestStatus,
          error: send.ingestError,
          requestId: send.requestId,
          deliveryIds:
            send.deliveryIds === null ? null : JSON.stringify(send.deliveryIds),
        })),
      );
      yield* db
        .run(
          sql`update events set
              ingest_status = sent.value ->> 'status',
              ingest_error = sent.value ->> 'error',
              request_id = sent.value ->> 'requestId',
              delivery_ids = sent.value ->> 'deliveryIds'
            from json_each(${json}) as sent
            where events.id = sent.value ->> 'id'`,
        )
        .pipe(failing("Ledger.recordSends"));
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
      yield* db
        .insert(arrivals)
        .values({
          eventId: id,
          receiver: arrival.receiver,
          deliveryId: arrival.deliveryId ?? "",
          attempt: arrival.attempt ?? 0,
          requestId: arrival.requestId,
          arrivedAt: at,
          bodyHash: arrival.bodyHash,
          signatureOk: arrival.signatureOk,
          missingHeaders: JSON.stringify(arrival.missingHeaders),
          hopArrived: arrival.hopArrived,
          answeredStatus: arrival.answeredStatus,
          answeredDelaySeconds: arrival.answeredDelaySeconds,
          repeats: 0,
        })
        .onConflictDoUpdate({
          target: [
            arrivals.eventId,
            arrivals.receiver,
            arrivals.deliveryId,
            arrivals.attempt,
          ],
          set: { repeats: sql`${arrivals.repeats} + 1` },
        })
        .pipe(failing("Ledger.arrive"));
      yield* db
        .update(events)
        .set({ nextCheckAt: sql`min(${events.nextCheckAt}, ${at})` })
        .where(and(eq(events.id, id), eq(events.verdict, "open")))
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

    const save = Effect.fn("Ledger.save")(function* (
      checks: ReadonlyArray<Checked>,
    ) {
      // A few at a time: each carries its steps, and a statement has a
      // size limit of its own.
      for (const chunk of chunks(checks, 25)) {
        const json = JSON.stringify(
          chunk.map((checked) => ({
            id: checked.id,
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
        // An attempt that arrived while the check ran made the event due
        // again; a later wake-up does not undo that.
        yield* db
          .run(
            sql`update events set
                verdict = checked.value ->> 'verdict',
                finding = checked.value ->> 'finding',
                steps = checked.value ->> 'steps',
                checked_at = checked.value ->> 'checkedAt',
                next_check_at = case
                  when events.next_check_at > (checked.value ->> 'checkedAt')
                    then min(events.next_check_at, checked.value ->> 'nextCheckAt')
                  else checked.value ->> 'nextCheckAt' end,
                said = checked.value ->> 'said',
                replayed_at = checked.value ->> 'replayedAt',
                replay_error = checked.value ->> 'replayError',
                first_attempt_millis = checked.value ->> 'firstAttemptMillis',
                repeats = checked.value ->> 'repeats'
              from json_each(${json}) as checked
              where events.id = checked.value ->> 'id'`,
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

      const timed = sql`${range} and first_attempt_millis is not null`;
      const [total] = Schema.decodeUnknownSync(Schema.Array(Count))(
        yield* db
          .all(
            sql`select count(*) as count from events indexed by events_window where ${timed}`,
          )
          .pipe(failing("Ledger.window")),
      );
      const howMany = total?.count ?? 0;
      if (howMany === 0) {
        return { counts, firstAttemptMillis: null };
      }
      const at = (rank: number) =>
        db
          .all(
            sql`select first_attempt_millis as value from events indexed by events_window
              where ${timed} order by first_attempt_millis limit 1 offset ${rank}`,
          )
          .pipe(
            failing("Ledger.window"),
            Effect.map(
              (found) =>
                Schema.decodeUnknownSync(Schema.Array(Value))(found)[0]
                  ?.value ?? 0,
            ),
          );
      const median = yield* at(Math.floor((howMany - 1) / 2));
      const p99 = yield* at(
        Math.min(howMany - 1, Math.ceil(howMany * 0.99) - 1),
      );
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
      const rows = yield* db
        .all(
          sql`select id from (select id from events indexed by events_verdict where verdict = 'right' and id < ${input.rightBefore} order by id limit ${input.limit})
            union all
            select id from (select id from events indexed by events_verdict where verdict = 'wrong' and id < ${input.wrongBefore} order by id limit ${input.limit})`,
        )
        .pipe(failing("Ledger.prune"));
      const ids = Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ id: Schema.String })),
      )(rows).map((row) => row.id);
      for (const chunk of chunks(ids)) {
        yield* db
          .delete(arrivals)
          .where(inArray(arrivals.eventId, chunk))
          .pipe(failing("Ledger.prune"));
        yield* db
          .delete(events)
          .where(inArray(events.id, chunk))
          .pipe(failing("Ledger.prune"));
      }
      return ids.length;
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

    const heartbeatOf = db
      .select()
      .from(heartbeat)
      .pipe(
        failing("Ledger.heartbeat"),
        Effect.map((rows) => {
          const at = (name: string) =>
            maybeMoment(rows.find((row) => row.name === name)?.at ?? null);
          return { lastSentAt: at("sent"), lastCheckedAt: at("checked") };
        }),
      );

    return Ledger.of({
      existing,
      insert,
      recordSends,
      find,
      arrive,
      arrivals: arrivalsOf,
      due,
      save,
      window,
      list,
      prune,
      beat,
      heartbeat: heartbeatOf,
    });
  }),
);
