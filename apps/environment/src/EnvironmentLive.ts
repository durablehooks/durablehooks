/**
 * The Cloudflare side of the environment object. What the object does is
 * `EnvironmentCore.ts`; this binds what it runs on and hands it over.
 *
 * In the outer Effect, which Alchemy runs while the stack is planned as
 * well as when an instance is constructed, it binds the migrations, the
 * dispatch, usage and alerts queues, the notices queue and the secrets
 * keys, and reads the deployment's settings: what is read there is what
 * Alchemy binds to the deployed Worker (docs/pitfalls.md, "A `Config` a Worker
 * needs must be read in its outer Effect"). In the inner Effect, once per
 * instance, it makes the core's ports of the instance's state
 * (`ObjectStorage`, `AlarmStore`, `ObjectSockets`) and of the queues
 * (`DispatchQueue`, `UsageReports`, `AlertQueue`), and builds the core.
 *
 * Every port runs with the context the instance was constructed with
 * (`runtime`), so the core needs nothing of its caller's. The runtime hands
 * the `webSocket*` handlers its own sockets, which are made the core's
 * `Socket`s here.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Cloudflare";
import {
  AlertQueue as AlertQueuePort,
  AlertQueueError,
} from "@durablehooks/alerts/application/AlertQueue";
import {
  DispatchQueue,
  DispatchQueueError,
} from "@durablehooks/delivery/application/DispatchQueue";
import { DirectoryWorker } from "./DirectoryWorker.ts";
import { failAs } from "@durablehooks/kernel/PersistenceError";

import * as Actions from "@durablehooks/routing/domain/Actions";
import * as Retention from "@durablehooks/delivery/domain/Retention";
import { Notices } from "@durablehooks/notices/application/Notices";
import * as QueuedNotices from "@durablehooks/notices-queue/QueuedNotices";
import * as SecretsKeySecret from "@durablehooks/secrets-store/SecretsKeySecret";
import { migrationsFromWorkspaceRoot } from "@durablehooks/sqlite/migrations";
import { relations } from "@durablehooks/sqlite/schema";
import {
  UsageReports,
  UsageReportsError,
} from "@durablehooks/usage/application/UsageReports";
import type { RuntimeContext } from "alchemy";
import { Array as Arr, Config, Context, Effect, Schema } from "effect";
import { AlarmStore } from "./AlarmStore.ts";
import { AlertQueue, AlertQueueMessage } from "./AlertQueueResource.ts";
import { DeliveryDispatch } from "./DispatchQueueResource.ts";
import { Environment } from "./Environment.ts";
import * as EnvironmentCore from "./EnvironmentCore.ts";
import { ObjectSockets, type Socket } from "./ObjectSockets.ts";
import { ObjectStorage } from "./ObjectStorage.ts";
import * as Schedules from "./Schedules.ts";
import {
  UsageReportMessage,
  UsageReportQueue,
} from "./UsageReportQueueResource.ts";

/** The most messages one `sendBatch` may carry. */
const maxBatch = 100;

// A message that cannot be encoded with its own Schema is a defect.
const encode = <S extends Schema.Top>(schema: S) => {
  const encodeValue = Schema.encodeEffect(schema);
  return (value: S["Type"]) => Effect.orDie(encodeValue(value));
};
const encodeUsageReportMessage = encode(UsageReportMessage);
const encodeAlertMessage = encode(AlertQueueMessage);

/**
 * How many days the deployment keeps an environment's history, if it says.
 * Read in the outer Effect, where Alchemy binds what is read to the
 * deployed Worker, as the schedules are (`Schedules.ts`).
 */
const retentionDays = Config.schema(
  Retention.DaysFromString,
  "DURABLEHOOKS_RETENTION_DAYS",
).pipe(Config.option);

/** workerd's global; the types this package loads do not declare it. */
type AutoResponsePair = Parameters<
  Cloudflare.DurableObjectState["Service"]["setWebSocketAutoResponse"]
>[0];
const autoResponsePair = (request: string, response: string) =>
  new (
    globalThis as unknown as {
      readonly WebSocketRequestResponsePair: new (
        request: string,
        response: string,
      ) => AutoResponsePair;
    }
  ).WebSocketRequestResponsePair(request, response);

/** The `readyState` of an open WebSocket, in workerd as in the standard. */
const OPEN = 1;

export default Environment.make(
  Effect.gen(function* () {
    // Read while the Worker is deployed, and embedded in its bundle.
    const migrations = yield* Cloudflare.SqlMigrations(
      migrationsFromWorkspaceRoot,
    );
    const bot = yield* Actions.configured.pipe(Effect.orDie);
    const signIn = yield* Config.Boolean("DURABLEHOOKS_AUTH").pipe(
      Config.withDefault(true),
      Effect.orDie,
    );
    // Register the service with Alchemy, then use its native fetcher so
    // interruption of the bounded check also aborts the subrequest.
    if (signIn) yield* Cloudflare.Workers.Fetch(DirectoryWorker);
    const bindings = yield* Cloudflare.Workers.WorkerEnvironment;
    const dispatch = yield* Cloudflare.Queues.WriteQueue(DeliveryDispatch);
    const usageQueue = yield* Cloudflare.Queues.WriteQueue(UsageReportQueue);
    // Where a tenant's alerts are handed off: never fails its caller.
    const alertQueue = yield* Cloudflare.Queues.WriteQueue(AlertQueue);
    // Where the environment's milestones are told: never fails its caller.
    const notices = yield* QueuedNotices.bind;
    // The secrets keys, a version each: bound to this Worker alone, each
    // read when first needed and kept for the instance's life.
    const secretsKeys = yield* SecretsKeySecret.bind;
    const state = yield* Cloudflare.DurableObjectState;
    // A retry setting that is not a list of waits is a broken deployment.
    const retryWaits = yield* Effect.orDie(Schedules.retryWaits);
    // So is a flush interval that is not a wait.
    const flushInterval = yield* Effect.orDie(Schedules.flushInterval);
    // And a retention that is not a whole number of days, at least one.
    const retention = yield* Effect.orDie(retentionDays);

    return Effect.gen(function* () {
      // Captured here so the ports need nothing from their caller.
      const runtime = yield* Effect.context<RuntimeContext>();
      const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
        effect.pipe(Effect.provideContext(runtime));

      /** One of the runtime's sockets, as the core uses it. */
      const socketOf = (socket: Cloudflare.WebSocket): Socket => ({
        send: (data) => socket.send(data),
        close: (code, reason) =>
          // One already closed throws, and that is fine.
          Effect.try(() => socket.ws.close(code, reason)).pipe(Effect.ignore),
        isOpen: () => socket.ws.readyState === OPEN,
        tags: run(state.getTags(socket.ws)),
        lastPing: run(state.getWebSocketAutoResponseTimestamp(socket.ws)),
        setAttachment: (schema, value) => socket.setAttachment(schema, value),
        getAttachment: (schema) => socket.getAttachment(schema),
      });

      const ports = Context.make(
        ObjectStorage,
        ObjectStorage.of({
          get: (key) => run(state.storage.get(key)),
          getMany: (keys) => run(state.storage.get([...keys])),
          put: (key, value) => run(state.storage.put(key, value)),
          putAll: (entries) => run(state.storage.put({ ...entries })),
          delete: (key) => Effect.asVoid(run(state.storage.delete(key))),
          deleteMany: (keys) =>
            Effect.asVoid(run(state.storage.delete([...keys]))),
          deleteAll: run(state.storage.deleteAll()),
          databaseSize: Effect.try(() => state.storage.sql.databaseSize),
        }),
      ).pipe(
        Context.add(
          AlarmStore,
          AlarmStore.of({
            get: run(state.storage.getAlarm()),
            set: (at) => run(state.storage.setAlarm(at)),
            delete: run(state.storage.deleteAlarm()),
          }),
        ),
        Context.add(
          ObjectSockets,
          ObjectSockets.of({
            list: (tag) =>
              Effect.map(run(state.getWebSockets(tag)), (found) =>
                found.map(socketOf),
              ),
            upgrade: (options) =>
              Cloudflare.upgrade(options).pipe(
                Effect.map(
                  ([response, socket]) => [response, socketOf(socket)] as const,
                ),
                Effect.provideService(Cloudflare.DurableObjectState, state),
                Effect.provideContext(runtime),
              ),
            autoRespond: (request, response) =>
              run(
                state.setWebSocketAutoResponse(
                  autoResponsePair(request, response),
                ),
              ),
          }),
        ),
        Context.add(
          DispatchQueue,
          DispatchQueue.of({
            enqueue: (messages) =>
              dispatch.sendBatch(messages.map((body) => ({ body }))).pipe(
                Effect.mapError((cause) => new DispatchQueueError({ cause })),
                Effect.provideContext(runtime),
              ),
          }),
        ),
        // One message per report, in batches of the most one call may send.
        Context.add(
          UsageReports,
          UsageReports.of({
            send: (reports) =>
              Effect.gen(function* () {
                const bodies = yield* Effect.forEach(
                  reports,
                  encodeUsageReportMessage,
                );
                for (const batch of Arr.chunksOf(bodies, maxBatch)) {
                  yield* usageQueue.sendBatch(batch.map((body) => ({ body })));
                }
              }).pipe(
                Effect.mapError((cause) => new UsageReportsError({ cause })),
                Effect.provideContext(runtime),
              ),
          }),
        ),
        // One message per alert and channel, in batches of the most one
        // call may send.
        Context.add(
          AlertQueuePort,
          AlertQueuePort.of({
            send: (messages) =>
              Effect.gen(function* () {
                const bodies = yield* Effect.forEach(
                  messages,
                  encodeAlertMessage,
                );
                for (const batch of Arr.chunksOf(bodies, maxBatch)) {
                  yield* alertQueue.sendBatch(batch.map((body) => ({ body })));
                }
              }).pipe(
                Effect.mapError((cause) => new AlertQueueError({ cause })),
                Effect.provideContext(runtime),
              ),
          }),
        ),
        Context.add(Notices, notices),
      );

      const core = yield* EnvironmentCore.make({
        objectId: state.id.toString(),
        ...(bot
          ? {
              botSource: {
                environment: bot.environment,
                source: bot.action.source,
              },
            }
          : {}),
        directoryAccess: signIn
          ? (id) =>
              Effect.tryPromise({
                try: (signal) => {
                  const directory = (bindings as Record<string, unknown>)[
                    DirectoryWorker.LogicalId
                  ] as {
                    fetch(
                      url: string,
                      init: { signal: AbortSignal },
                    ): Promise<{ status: number }>;
                  };
                  return directory.fetch("https://directory.internal/" + id, {
                    signal,
                  });
                },
                catch: (cause) => cause,
              }).pipe(
                Effect.flatMap(({ status }) =>
                  status === 204 || status === 404
                    ? Effect.succeed(status === 204)
                    : Effect.fail(status),
                ),
                failAs("Directory.exists"),
              )
          : undefined,
        retryWaits,
        flushInterval,
        retentionDays: retention,
        secretsKeys,
        // Runs when an instance wakes, after the gone marker was looked
        // for: pending migrations are applied to its own database first.
        openDatabase: Drizzle.DurableObject({ migrations, relations }).pipe(
          Effect.provideService(Cloudflare.DurableObjectState, state),
          Effect.provideContext(runtime),
        ),
      }).pipe(Effect.provideContext(ports));

      return {
        ...core,
        // The runtime hands these its own sockets.
        webSocketMessage: (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) => core.webSocketMessage(socketOf(socket), message),
        webSocketClose: (
          socket: Cloudflare.WebSocket,
          code: number,
          reason: string,
          wasClean: boolean,
        ) => core.webSocketClose(socketOf(socket), code, reason, wasClean),
        webSocketError: (socket: Cloudflare.WebSocket, error: unknown) =>
          core.webSocketError(socketOf(socket), error),
      };
    });
  }),
);
