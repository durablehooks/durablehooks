/**
 * The environment object's ports, on stand-ins in memory, for the harness
 * that builds the real `EnvironmentCore` in Bun (`ObjectHarness.ts`).
 *
 * - `ObjectStorage`: a `Map`, every value structured-cloned in and out, as
 *   the runtime's storage keeps a copy and hands back another.
 * - `AlarmStore`: keeps the one time asked for. The harness fires the
 *   core's `alarm` when the test's clock reaches it, and clears it first,
 *   as the runtime does: an alarm that fired is spent.
 * - `ObjectSockets`: sockets that keep every frame sent on them, their
 *   tags and their attachment, and whether they were closed.
 * - `DispatchQueue`: keeps the messages; the harness hands them to the
 *   dispatcher when the test lets things happen.
 * - `UsageReports`, `AlertQueue`, `Notices`: keep what was sent, in order.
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
import { Context, Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { AlarmStore } from "../../src/AlarmStore.ts";
import { ObjectSockets, type Socket } from "../../src/ObjectSockets.ts";
import { ObjectStorage } from "../../src/ObjectStorage.ts";

/** A socket the object was handed, and everything done with it. */
export interface RecordedSocket extends Socket {
  /** Every text frame the object sent on it, in order. */
  readonly frames: ReadonlyArray<string>;
  /** How it was closed, or `null` while it is open. */
  readonly closed: { readonly code: number; readonly reason: string } | null;
}

/** What the object handed off through its queues, in order. */
export interface Sent {
  readonly dispatch: ReadonlyArray<DispatchMessage>;
  readonly usage: ReadonlyArray<UsageReport>;
  readonly alerts: ReadonlyArray<AlertMessage>;
  readonly notices: ReadonlyArray<Notice>;
}

const makeSocket = (tags: ReadonlyArray<string>) => {
  const frames: Array<string> = [];
  let closed: { code: number; reason: string } | null = null;
  let attachment: unknown;
  const socket: RecordedSocket = {
    get frames() {
      return [...frames];
    },
    get closed() {
      return closed;
    },
    send: (data) =>
      Effect.sync(() => {
        if (closed === null) frames.push(data);
      }),
    close: (code, reason) =>
      Effect.sync(() => {
        closed ??= { code, reason };
      }),
    isOpen: () => closed === null,
    tags: Effect.succeed([...tags]),
    lastPing: Effect.succeed(null),
    setAttachment: (schema, value) =>
      Effect.map(Schema.encodeUnknownEffect(schema)(value), (encoded) => {
        attachment = structuredClone(encoded);
      }),
    getAttachment: (schema) =>
      Schema.decodeUnknownEffect(schema)(structuredClone(attachment)),
  };
  return socket;
};

/** The ports, and what a test reads of them. */
export const make = () => {
  const storage = new Map<string, unknown>();
  let alarm: number | null = null;
  const sockets: Array<RecordedSocket> = [];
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
      deleteAll: Effect.sync(() => {
        storage.clear();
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
    Context.add(
      ObjectSockets,
      ObjectSockets.of({
        list: (tag) =>
          Effect.sync(() =>
            sockets.filter(
              (socket) =>
                tag === undefined || Effect.runSync(socket.tags).includes(tag),
            ),
          ),
        upgrade: (options) =>
          Effect.sync(() => {
            const socket = makeSocket(options?.tags ?? []);
            sockets.push(socket);
            return [HttpServerResponse.empty({ status: 101 }), socket] as const;
          }),
        autoRespond: () => Effect.void,
      }),
    ),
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
          Effect.sync(() => {
            usage.push(...reports);
          }),
      }),
    ),
    Context.add(
      AlertQueue,
      AlertQueue.of({
        send: (messages) =>
          Effect.sync(() => {
            alerts.push(...messages);
          }),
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
    sockets: (): ReadonlyArray<RecordedSocket> => [...sockets],
    sent: (): Sent => ({
      dispatch: [...dispatch],
      usage: [...usage],
      alerts: [...alerts],
      notices: [...notices],
    }),
  };
};

export type ObjectPorts = ReturnType<typeof make>;
