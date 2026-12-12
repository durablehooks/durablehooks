/**
 * `Threads` on the control database: the `notice_threads` table, the
 * notifier's threads in Slack, a row per key naming the thread's first
 * message. Every method is one statement, since D1 holds no transaction.
 *
 * - `open` writes every key in one statement: the keys are sent as one
 *   JSON value, read with `json_each`, as the directory's reads by a list
 *   are (D1 binds at most 100 values to a statement). A key already naming
 *   this message is left with its notes; a key naming another is moved.
 * - `note` appends to the notes of every row naming the message, in the
 *   database (`json_insert`), so a note added by another notifier
 *   meanwhile is kept in the rows, and answers the notes after.
 *
 * The first message and the notes are kept as their JSON forms. A row that
 * does not decode fails the read, which the announcer takes as no thread.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import {
  type Thread,
  Threads,
} from "@durablehooks/notices/application/Threads";
import type { StagedKey } from "@durablehooks/notices/domain/RetireDeploy";
import { SlackMessage } from "@durablehooks/notices/domain/SlackMessage";
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
import { and, eq, lt, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { noticeThreads } from "./schema.ts";

const MessageJson = Schema.fromJsonString(SlackMessage);
const encodeMessage = Schema.encodeSync(MessageJson);
const NotesJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeNotes = Schema.encodeSync(NotesJson);
const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(NotesJson));

const Row = Schema.Struct({
  key: Schema.NonEmptyString,
  channel: Schema.NonEmptyString,
  ts: Schema.NonEmptyString,
  message: MessageJson,
  notes: NotesJson,
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const columns = {
  key: noticeThreads.key,
  channel: noticeThreads.channel,
  ts: noticeThreads.ts,
  message: noticeThreads.message,
  notes: noticeThreads.notes,
};

const threadOf = (row: typeof Row.Type): Thread => ({
  ref: new SlackRef({ channel: row.channel, ts: row.ts }),
  message: row.message,
  notes: row.notes,
});

/** A list as the one value a statement binds, for `json_each`. */
const json = (keys: ReadonlyArray<string>) => JSON.stringify(keys);

export const layer = Layer.effect(
  Threads,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const find = Effect.fn("Threads.find")(function* (key: string) {
      const rows = yield* decodeRows(
        yield* db
          .select(columns)
          .from(noticeThreads)
          .where(eq(noticeThreads.key, key)),
      );
      return Option.map(Option.fromNullishOr(rows[0]), threadOf);
    }, failAs("Threads.find"));

    const findMany = Effect.fn("Threads.findMany")(function* (
      keys: ReadonlyArray<string>,
    ) {
      if (keys.length === 0) {
        return new Map<string, Thread>();
      }
      const rows = yield* decodeRows(
        yield* db
          .select(columns)
          .from(noticeThreads)
          .where(
            sql`${noticeThreads.key} IN (SELECT value FROM json_each(${json(keys)}))`,
          ),
      );
      return new Map(rows.map((row) => [row.key, threadOf(row)]));
    }, failAs("Threads.findMany"));

    const open = Effect.fn("Threads.open")(function* (input: {
      readonly keys: ReadonlyArray<string>;
      readonly ref: SlackRef;
      readonly message: SlackMessage;
      readonly notes: ReadonlyArray<string>;
      readonly at: DateTime.Utc;
    }) {
      if (input.keys.length === 0) {
        return;
      }
      // `WHERE true` lets SQLite read `ON CONFLICT` as the upsert's, after
      // a `SELECT`.
      yield* db.run(sql`
        INSERT INTO notice_threads (key, channel, ts, message, notes, opened_at)
        SELECT value, ${input.ref.channel}, ${input.ref.ts},
               ${encodeMessage(input.message)}, ${encodeNotes(input.notes)},
               ${DateTime.toEpochMillis(input.at)}
        FROM json_each(${json(input.keys)})
        WHERE true
        ON CONFLICT (key) DO UPDATE SET
          channel = excluded.channel,
          ts = excluded.ts,
          message = excluded.message,
          notes = excluded.notes,
          opened_at = excluded.opened_at
        WHERE notice_threads.channel <> excluded.channel
           OR notice_threads.ts <> excluded.ts
      `);
    }, failAs("Threads.open"));

    const note = Effect.fn("Threads.note")(function* (
      ref: SlackRef,
      line: string,
    ) {
      const rows = yield* db
        .update(noticeThreads)
        .set({
          notes: sql`json_insert(${noticeThreads.notes}, '$[#]', ${line})`,
        })
        .where(
          and(
            eq(noticeThreads.channel, ref.channel),
            eq(noticeThreads.ts, ref.ts),
          ),
        )
        .returning({ notes: noticeThreads.notes });
      // Every row of the message carries the same notes: any one says them.
      const notes = yield* decodeNotes(rows.map((row) => row.notes));
      return Option.fromNullishOr(notes[0]);
    }, failAs("Threads.note"));

    const pointsTo = (ref: SlackRef) =>
      and(eq(noticeThreads.channel, ref.channel), eq(noticeThreads.ts, ref.ts));
    const retire = Effect.fn("Threads.retire")(function* (
      stagedKey: StagedKey,
    ) {
      // Duplicate deliveries for the same start share a single pending edit.
      yield* db.run(sql`
        UPDATE OR REPLACE notice_threads
        SET key = 'retire:' || channel || ':' || ts
        WHERE key = ${stagedKey}
      `);
    }, failAs("Threads.retire"));

    const completeRetirement = Effect.fn("Threads.completeRetirement")(
      function* (ref: SlackRef) {
        yield* db.delete(noticeThreads).where(
          and(
            pointsTo(ref),
            sql`(${noticeThreads.key} GLOB 'deploy:*'
          OR ${noticeThreads.key} GLOB 'retire:*'
          OR ${noticeThreads.key} GLOB 'stage-deploy:*')`,
          ),
        );
      },
      failAs("Threads.completeRetirement"),
    );

    const retiring = Effect.gen(function* () {
      const rows = yield* decodeRows(
        yield* db
          .select(columns)
          .from(noticeThreads)
          .where(sql`${noticeThreads.key} GLOB 'retire:*'`)
          .limit(10),
      );
      return rows.map(threadOf);
    }).pipe(failAs("Threads.retiring"), Effect.withSpan("Threads.retiring"));

    const forget = Effect.fn("Threads.forget")(function* (
      keys: ReadonlyArray<string>,
      ref?: SlackRef,
    ) {
      if (keys.length === 0) {
        return;
      }
      yield* db
        .delete(noticeThreads)
        .where(
          and(
            sql`${noticeThreads.key} IN (SELECT value FROM json_each(${json(keys)}))`,
            ref === undefined ? undefined : pointsTo(ref),
          ),
        );
    }, failAs("Threads.forget"));

    const forgetOpenedBefore = Effect.fn("Threads.forgetOpenedBefore")(
      function* (at: DateTime.Utc) {
        yield* db
          .delete(noticeThreads)
          .where(
            and(
              lt(noticeThreads.openedAt, DateTime.toEpochMillis(at)),
              sql`${noticeThreads.key} NOT GLOB 'retire:*'`,
            ),
          );
      },
      failAs("Threads.forgetOpenedBefore"),
    );

    return Threads.of({
      find,
      findMany,
      open,
      note,
      retire,
      completeRetirement,
      retiring,
      forget,
      forgetOpenedBefore,
    });
  }),
);
