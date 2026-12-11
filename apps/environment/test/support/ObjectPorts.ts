/**
 * The environment object's ports, on stand-ins in memory, for the harness
 * that builds the real `EnvironmentCore` in Bun (`ObjectHarness.ts`).
 *
 * - `ObjectStorage`: a `Map`, every value structured-cloned in and out, as
 *   the runtime's storage keeps a copy and hands back another. `deleteAll`
 *   empties the database too, as workerd's does: every table the object's
 *   database holds is dropped (the one `holdDatabase` was given when the
 *   object opened it), so anything that read it after a purge would fail.
 * - `AlarmStore`: keeps the one time asked for. The harness fires the
 *   core's `alarm` when the test's clock reaches it, and clears it first,
 *   as the runtime does: an alarm that fired is spent.
 * - `ObjectSockets`: the runtime's sockets and a client at the far end of
 *   each (`Sockets.ts`).
 * - `DispatchQueue`: keeps the messages; the harness hands them to the
 *   dispatcher when the test lets things happen.
 * - `UsageReports`, `AlertQueue`, `Notices`: keep what was sent, in order.
 *   A usage report and an alert are encoded with the Schema their queue
 *   carries them in (`UsageReportMessage`, `AlertQueueMessage`), as the
 *   Cloudflare side encodes them (`EnvironmentLive.ts`), and a value that
 *   cannot be is a defect there as here; what a test reads is decoded
 *   back, as the meter and the alerter decode it.
 */
import { AlertQueue } from "@durablehooks/alerts/application/AlertQueue";
import type { AlertMessage } from "@durablehooks/alerts/domain/Alert";
import {
  type DispatchMessage,
  DispatchQueue,
} from "@durablehooks/delivery/application/DispatchQueue";
import type { Notice } from "@durablehooks/notices/domain/Notice";
import { Notices } from "@durablehooks/notices/application/Notices";
import { UsageReports } from "@durablehooks/usage/application/UsageReports";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import type { Database } from "@durablehooks/sqlite/Database";
import { sql } from "drizzle-orm";
import { Context, Effect, Schema } from "effect";
import { AlarmStore } from "../../src/AlarmStore.ts";
import { AlertQueueMessage } from "../../src/AlertQueueResource.ts";
import { ObjectSockets } from "../../src/ObjectSockets.ts";
import { ObjectStorage } from "../../src/ObjectStorage.ts";
import { UsageReportMessage } from "../../src/UsageReportQueueResource.ts";
import * as Sockets from "./Sockets.ts";

/**
 * A value through its queue's Schema and back: encoded as the Cloudflare
 * side sends it, a defect if it cannot be, and decoded as its consumer
 * reads it.
 */
const throughQueue = <S extends Schema.Top>(schema: S) => {
  const encode = Schema.encodeEffect(schema);
  const decode = Schema.decodeUnknownEffect(schema);
  return (value: S["Type"]) =>
    Effect.orDie(Effect.flatMap(encode(value), decode)) as Effect.Effect<
      S["Type"]
    >;
};
const usageThroughQueue = throughQueue(UsageReportMessage);
const alertThroughQueue = throughQueue(AlertQueueMessage);

const StoredObjects = Schema.Array(
  Schema.Struct({ type: Schema.String, name: Schema.String }),
);

/**
 * Drops every table and view of the database, as workerd's `deleteAll`
 * takes the object's SQL database with its keys.
 */
const emptyDatabase = (db: Database["Service"]) =>
  Effect.gen(function* () {
    const objects = yield* Schema.decodeUnknownEffect(StoredObjects)(
      yield* db.all(
        sql`SELECT type, name FROM sqlite_master WHERE type IN ('view', 'table') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC`,
      ),
    );
    yield* db.run(sql`PRAGMA foreign_keys = OFF`);
    for (const { type, name } of objects) {
      yield* db.run(
        sql.raw(`DROP ${type === "view" ? "VIEW" : "TABLE"} "${name}"`),
      );
    }
  }).pipe(Effect.orDie);

/** What the object handed off through its queues, in order. */
export interface Sent {
  readonly dispatch: ReadonlyArray<DispatchMessage>;
  readonly usage: ReadonlyArray<UsageReport>;
  readonly alerts: ReadonlyArray<AlertMessage>;
  readonly notices: ReadonlyArray<Notice>;
}

/** The ports, and what a test reads of them. */
export const make = () => {
  const storage = new Map<string, unknown>();
  let database: Database["Service"] | null = null;
  let alarm: number | null = null;
  const sockets = Sockets.make();
  const queued: Array<DispatchMessage> = [];
  const dispatch: Array<DispatchMessage> = [];
  const usage: Array<UsageReport> = [];
  const alerts: Array<AlertMessage> = [];
  const notices: Array<Notice> = [];

  const context = Context.make(
    ObjectStorage,
    ObjectStorage.of({
      get: <T>(key: string) =>
        Effect.sync(() => structuredClone(storage.get(key)) as T | undefined),
      getMany: <T>(keys: ReadonlyArray<string>) =>
        Effect.sync(() => {
          const found = new Map<string, T>();
          for (const key of keys) {
            if (storage.has(key)) {
              found.set(key, structuredClone(storage.get(key)) as T);
            }
          }
          return found;
        }),
      put: (key, value) =>
        Effect.sync(() => {
          storage.set(key, structuredClone(value));
        }),
      putAll: (entries) =>
        Effect.sync(() => {
          for (const [key, value] of Object.entries(entries)) {
            storage.set(key, structuredClone(value));
          }
        }),
      delete: (key) =>
        Effect.sync(() => {
          storage.delete(key);
        }),
      deleteMany: (keys) =>
        Effect.sync(() => {
          for (const key of keys) storage.delete(key);
        }),
      deleteAll: Effect.suspend(() => {
        storage.clear();
        return database === null ? Effect.void : emptyDatabase(database);
      }),
      // A reading of some size: what it is does not matter here.
      databaseSize: Effect.succeed(4096),
    }),
  ).pipe(
    Context.add(
      AlarmStore,
      AlarmStore.of({
        get: Effect.sync(() => alarm),
        set: (at) =>
          Effect.sync(() => {
            alarm = at;
          }),
        delete: Effect.sync(() => {
          alarm = null;
        }),
      }),
    ),
    Context.add(ObjectSockets, sockets.port),
    Context.add(
      DispatchQueue,
      DispatchQueue.of({
        enqueue: (messages) =>
          Effect.sync(() => {
            const copies = structuredClone([...messages]);
            queued.push(...copies);
            dispatch.push(...copies);
          }),
      }),
    ),
    Context.add(
      UsageReports,
      UsageReports.of({
        send: (reports) =>
          Effect.forEach(reports, usageThroughQueue).pipe(
            Effect.map((carried) => {
              usage.push(...carried);
            }),
          ),
      }),
    ),
    Context.add(
      AlertQueue,
      AlertQueue.of({
        send: (messages) =>
          Effect.forEach(messages, alertThroughQueue).pipe(
            Effect.map((carried) => {
              alerts.push(...carried);
            }),
          ),
      }),
    ),
    Context.add(
      Notices,
      Notices.of({
        send: (notice) =>
          Effect.sync(() => {
            notices.push(notice);
          }),
      }),
    ),
  );

  return {
    context,
    /** The database the object opened, which `deleteAll` empties. */
    holdDatabase: (db: Database["Service"]) => {
      database = db;
    },
    /** The time the object's alarm is set for, or `null`. */
    alarm: () => alarm,
    /** Spends the alarm, as the runtime does before it runs the handler. */
    spendAlarm: () => {
      alarm = null;
    },
    /** Takes the dispatch messages not yet handed to the dispatcher. */
    takeQueued: (): ReadonlyArray<DispatchMessage> =>
      queued.splice(0, queued.length),
    /** Puts a message back, as a queue does one its consumer retried. */
    requeue: (message: DispatchMessage) => {
      queued.push(message);
    },
    hasQueued: () => queued.length > 0,
    /** The runtime's sockets, and their clients. */
    sockets,
    sent: (): Sent => ({
      dispatch: [...dispatch],
      usage: [...usage],
      alerts: [...alerts],
      notices: [...notices],
    }),
  };
};

export type ObjectPorts = ReturnType<typeof make>;
