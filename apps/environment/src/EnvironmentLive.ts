/**
 * What runs inside each environment object: it opens the environment's
 * database, migrates it, and answers the calls of `EnvironmentRpc` by running
 * the contexts' use cases on it.
 *
 * The one piece of logic here that is not wiring is where routing's answer
 * becomes the delivery context's input: in `receive` and `replayRequest`,
 * where a webhook goes; and in `Destinations`, where a destination points
 * now, which the delivery context asks each time it hands a delivery out.
 * Neither context knows about the other, so the place that hosts both joins
 * them.
 *
 * The relay's socket (`RelaySockets.ts`) is both a port of the delivery
 * context, `Listeners`, through which it is nudged, and a caller of it, for
 * `Take` and `Outcome`. So it is built first, and its message handler is
 * given the use cases once they exist.
 *
 * **Watchers** (`WatcherSockets.ts`) are sent each row of the change log as
 * it is written. Nothing in the contexts tells them: the rows are read back
 * by sequence. So every call and handler here that can write to the log is
 * wrapped in `published`, which runs `publish` after it, whether it
 * succeeded or failed (a failure can come after a write), and never lets
 * publishing fail or delay it beyond reading which watchers there are. A
 * new call that writes must be wrapped too, or watchers see its rows only
 * when something else writes.
 *
 * **Paused.** An operator's suspension is the delivery context's pause
 * (`Pauses`), kept in the environment's own database, so the rule that a
 * paused environment takes nothing and sends nothing is decided and tested
 * in one place, in that context. This file only passes the calls on, and
 * has no rule of its own about it.
 *
 * **Gone.** A deleted environment's object is emptied by `purge`, which
 * leaves one key in storage, `goneKey`. Migrations run when an instance is
 * constructed (`Drizzle.DurableObject` applies whatever its history table
 * lacks), and emptying storage drops that table too, so an emptied object
 * constructed again would quietly recreate every table and take webhooks
 * again. So the marker is read first, before the database is opened: an
 * instance that finds it opens no database, runs no migration, and answers
 * every call with `EnvironmentGone`. The instance that purged switches to
 * the same answers at once, and keeps them until it is evicted; the next
 * instance is constructed from the marker alone. It is not restarted with
 * `state.abort`: a reset breaks the stubs other Workers hold for it, and
 * their next calls fail as unreachable instead of being refused.
 *
 * The retry schedule is the default unless the deployment sets
 * `DURABLEHOOKS_RETRY_SECONDS`: whole seconds, one wait per retry, separated
 * by commas (`30,120,600`). Empty means no retries. The tests set it to
 * waits of a second or two.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Cloudflare";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { Destinations } from "@durablehooks/delivery/application/Destinations";
import {
  DispatchQueue,
  DispatchQueueError,
} from "@durablehooks/delivery/application/DispatchQueue";
import { Listeners } from "@durablehooks/delivery/application/Listeners";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import {
  IncomingRequest,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { RetryPolicy } from "@durablehooks/delivery/application/RetryPolicy";
import { Wakeup } from "@durablehooks/delivery/application/Wakeup";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Routing } from "@durablehooks/routing/application/Routing";
import {
  DestinationName,
  SourceName,
  sourceOf,
} from "@durablehooks/routing/domain/Names";
import type {
  RoutingDefinition,
  Target,
} from "@durablehooks/routing/domain/RoutingDefinition";
import * as ChangeLog from "@durablehooks/sqlite/ChangeLog";
import { Database } from "@durablehooks/sqlite/Database";
import * as DeliveryRepositorySqlite from "@durablehooks/sqlite/DeliveryRepositorySqlite";
import { migrationsFromWorkspaceRoot } from "@durablehooks/sqlite/migrations";
import * as PauseRepositorySqlite from "@durablehooks/sqlite/PauseRepositorySqlite";
import * as RequestRepositorySqlite from "@durablehooks/sqlite/RequestRepositorySqlite";
import * as RoutingRepositorySqlite from "@durablehooks/sqlite/RoutingRepositorySqlite";
import * as StatsRepositorySqlite from "@durablehooks/sqlite/StatsRepositorySqlite";
import { relations } from "@durablehooks/sqlite/schema";
import type { RuntimeContext } from "alchemy";
import {
  Config,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerResponse } from "effect/http";
import { DeliveryDispatch } from "./DispatchQueueResource.ts";
import * as RelaySockets from "./RelaySockets.ts";
import * as WatcherSockets from "./WatcherSockets.ts";
import {
  ActivityWire,
  AppliedRoutingWire,
  CountQueryWire,
  DeliveriesQueryWire,
  DeliveryCountWire,
  DeliveryDetailsWire,
  DeliveryDetailWire,
  DeliveryPageWire,
  DeliveryWire,
  DispatchJobWire,
  Environment,
  EnvironmentGone,
  type EnvironmentRpc,
  PausedSinceWire,
  PresenceWire,
  ReceivedWire,
  RecordAttemptWire,
  DeliveriesWire,
  ReplayedBatchWire,
  ReplayQueryWire,
  RequestPageWire,
  RequestsQueryWire,
  RequestWire,
  RoutingDefinitionWire,
  SinceWire,
} from "./Environment.ts";

// Arguments arrive from another Worker as plain data, so they are checked
// again here. A caller that sends something else has a bug: it is a defect.
const decode = <S extends Schema.Top>(schema: S) => {
  const decodeUnknown = Schema.decodeUnknownEffect(schema);
  return (input: unknown) => Effect.orDie(decodeUnknown(input));
};

// A result that cannot be encoded with its own Schema is a defect too.
const encode = <S extends Schema.Top>(schema: S) => {
  const encodeValue = Schema.encodeEffect(schema);
  return (value: S["Type"]) => Effect.orDie(encodeValue(value));
};

const decodeIncoming = decode(IncomingRequest);
const decodeRequestsQuery = decode(RequestsQueryWire);
const decodeDeliveriesQuery = decode(DeliveriesQueryWire);
const decodeCountQuery = decode(CountQueryWire);
const decodeWindow = decode(Window);
const decodeRequestId = decode(RequestId);
const decodeDeliveryId = decode(DeliveryId);
const decodeEnvironmentId = decode(EnvironmentId);
const decodeAttempt = decode(RecordAttemptWire);
const decodeDefinition = decode(RoutingDefinitionWire);
const decodeReplayQuery = decode(ReplayQueryWire);
const decodeDestinationName = decode(Schema.NullOr(Schema.String));

const encodeReceived = encode(ReceivedWire);
const encodeRequest = encode(RequestWire);
const encodeRequestPage = encode(RequestPageWire);
const encodeDelivery = encode(DeliveryWire);
const encodeDeliveryPage = encode(DeliveryPageWire);
const encodeDeliveryCount = encode(DeliveryCountWire);
const encodeDeliveryDetail = encode(DeliveryDetailWire);
const encodeDeliveryDetails = encode(DeliveryDetailsWire);
const encodeActivity = encode(ActivityWire);
const encodeJob = encode(DispatchJobWire);
const encodeRouting = encode(AppliedRoutingWire);
const encodePresence = encode(PresenceWire);
const encodeReplayed = encode(ReplayedBatchWire);
const encodeDeliveries = encode(DeliveriesWire);
const encodeSince = encode(SinceWire);
const encodePausedSince = encode(PausedSinceWire);

/**
 * The one key a deleted environment's storage keeps. Its presence is what
 * makes an instance refuse everything instead of opening a database.
 */
const goneKey = "durablehooks.gone";

const gone = Effect.fail(new EnvironmentGone({}));

/** Closes a socket; one already closed throws, and that is fine. */
const closeSocket = (socket: Cloudflare.WebSocket, reason: string) =>
  Effect.try(() => socket.ws.close(1001, reason)).pipe(Effect.ignore);

/** The handlers only the runtime calls, beside the calls of `EnvironmentRpc`. */
type RuntimeHandler =
  "fetch" | "webSocketMessage" | "webSocketClose" | "webSocketError" | "alarm";

const isDestinationName = Schema.is(DestinationName);
const isSourceName = Schema.is(SourceName);

/** A routing target, as the delivery context is given it. */
const deliveryTarget = (target: Target) => ({
  destination: target.destination,
  url: target.url,
  timeoutSeconds: target.timeoutSeconds,
  via: target.via,
});

/** Where a webhook from the source a path names goes, in this routing. */
const targetsOf = (definition: RoutingDefinition, source: string | null) =>
  source !== null && isSourceName(source)
    ? definition.targetsFor(source).map(deliveryTarget)
    : [];

/**
 * The deployment's retry schedule, if it sets one. Read in the outer
 * Effect, where Alchemy binds what is read to the deployed Worker.
 */
const retrySeconds = Config.schema(
  RetrySchedule.WaitsFromString,
  "DURABLEHOOKS_RETRY_SECONDS",
).pipe(Config.option);

export default Environment.make(
  Effect.gen(function* () {
    // Read while the Worker is deployed, and embedded in its bundle.
    const migrations = yield* Cloudflare.SqlMigrations(
      migrationsFromWorkspaceRoot,
    );
    const dispatch = yield* Cloudflare.Queues.WriteQueue(DeliveryDispatch);
    const state = yield* Cloudflare.DurableObjectState;
    // A setting that is not a list of whole seconds is a broken deployment.
    const RetryPolicyLive = Option.match(yield* Effect.orDie(retrySeconds), {
      onNone: () => RetryPolicy.layer,
      onSome: (seconds) =>
        RetryPolicy.layerWith(RetrySchedule.fromSeconds(seconds)),
    });

    return Effect.gen(function* () {
      // Captured here so the adapters need nothing from their caller.
      const runtime = yield* Effect.context<RuntimeContext>();

      // An object has one alarm, and this is the only code that touches
      // it: the sweep's wake-up, moved earlier when asked, never later, and
      // taken back when the environment is paused or purged.
      const wakeup = Wakeup.of({
        noLaterThan: (time) =>
          Effect.gen(function* () {
            const at = DateTime.toEpochMillis(time);
            const set = yield* state.storage.getAlarm();
            if (set === null || set > at) {
              yield* state.storage.setAlarm(at);
            }
          }).pipe(Effect.provideContext(runtime)),
        cancel: state.storage
          .deleteAlarm()
          .pipe(Effect.provideContext(runtime)),
      });

      /**
       * Empties the object for good: closes every socket, takes back the
       * alarm, deletes all of storage, then writes the marker. Each step
       * is harmless to repeat, so a purge that stopped part-way is
       * finished by purging again.
       */
      const purgeStorage = Effect.gen(function* () {
        for (const socket of yield* state.getWebSockets()) {
          yield* closeSocket(socket, "This environment was deleted.");
        }
        yield* wakeup.cancel;
        yield* state.storage.deleteAll();
        yield* state.storage.put(goneKey, true);
      }).pipe(Effect.withSpan("Environment.purge"));

      /**
       * What a purged object answers: `EnvironmentGone` to every call, a
       * plain 404 to an upgrade, and a socket that somehow speaks is
       * closed. Purging again only makes sure of the marker. Every call
       * of `EnvironmentRpc` is here (`satisfies` below checks the names).
       */
      const goneHandlers = {
        fetch: Effect.succeed(
          HttpServerResponse.text("This environment was deleted.", {
            status: 404,
          }),
        ),
        webSocketMessage: (
          socket: Cloudflare.WebSocket,
          _message: string | ArrayBuffer,
        ) => closeSocket(socket, "This environment was deleted."),
        webSocketClose: (
          socket: Cloudflare.WebSocket,
          _code: number,
          _reason: string,
          _wasClean: boolean,
        ) => closeSocket(socket, "This environment was deleted."),
        webSocketError: (_socket: Cloudflare.WebSocket, _error: unknown) =>
          Effect.void,
        alarm: () => wakeup.cancel,
        presence: () => gone,
        receive: (_input: unknown) => gone,
        listRequests: (_query: unknown) => gone,
        getRequest: (_id: unknown) => gone,
        requestDeliveries: (_id: unknown) => gone,
        activity: (_window: unknown) => gone,
        listDeliveries: (_query: unknown) => gone,
        countDeliveries: (_query: unknown) => gone,
        getDelivery: (_id: unknown) => gone,
        claimDelivery: (_id: unknown) => gone,
        recordAttempt: (_input: unknown) => gone,
        replayDelivery: (_id: unknown) => gone,
        replayDeliveries: (_query: unknown) => gone,
        replayRequest: (_id: unknown, _destination: unknown) => gone,
        applyRouting: (_environmentId: unknown, _definition: unknown) => gone,
        getRouting: () => gone,
        pause: () => gone,
        resume: () => gone,
        pausedSince: () => gone,
        purge: () => purgeStorage,
      } satisfies Record<keyof EnvironmentRpc | RuntimeHandler, unknown>;

      // Read before the database is opened: a purged object must not run
      // its migrations, which would create its tables again.
      if ((yield* state.storage.get<boolean>(goneKey)) === true) {
        yield* Effect.logInfo(
          "a deleted environment's object woke: it refuses",
        );
        return goneHandlers;
      }

      // Runs when an instance wakes, before it answers any call: pending
      // migrations are applied to this instance's own database first.
      const db = yield* Drizzle.DurableObject({ migrations, relations });

      const DispatchQueueLive = Layer.succeed(
        DispatchQueue,
        DispatchQueue.of({
          enqueue: (messages) =>
            dispatch.sendBatch(messages.map((body) => ({ body }))).pipe(
              Effect.mapError((cause) => new DispatchQueueError({ cause })),
              Effect.provideContext(runtime),
            ),
        }),
      );

      // The wake-up is the object's one alarm.
      const WakeupLive = Layer.succeed(Wakeup, wakeup);

      // Watchers read the change log of this instance's own database.
      const watchers = WatcherSockets.make(state, {
        latest: ChangeLog.latest.pipe(Effect.provideService(Database, db)),
        after: (sequence, limit) =>
          ChangeLog.after(sequence, limit).pipe(
            Effect.provideService(Database, db),
          ),
      });

      // The relay's socket: its own module, beside the typed calls. A
      // watcher's upgrade is handed on to `watchers`.
      const relay = yield* RelaySockets.make(
        state,
        watchers.accept,
        watchers.announceListener,
      );

      const ListenersLive = Layer.succeed(
        Listeners,
        Listeners.of({
          nudge: relay.nudge.pipe(Effect.provideContext(runtime)),
        }),
      );

      // Where a delivery's destination points now: routing's answer, read
      // each time a delivery is handed out.
      const DestinationsLive = Layer.effect(
        Destinations,
        Effect.map(Effect.service(Routing), (routing) =>
          Destinations.of({
            find: (name) =>
              routing.current.pipe(
                Effect.map(({ definition }) =>
                  Option.fromNullishOr(
                    isDestinationName(name)
                      ? definition.target(name)
                      : undefined,
                  ).pipe(Option.map(deliveryTarget)),
                ),
              ),
          }),
        ),
      );

      const services = yield* Layer.build(
        Layer.mergeAll(
          Requests.layer,
          Deliveries.layer,
          DeliveryReads.layer,
          Replays.layer,
          Pauses.layer,
          ActivityOverview.layer,
        ).pipe(
          // Resuming asks the sweep for its wake-up: one sweep for both.
          Layer.provideMerge(Sweep.layer),
          // Routing is one of the services, and the delivery context's
          // `Destinations` reads it.
          Layer.provide(DestinationsLive),
          Layer.provideMerge(Routing.layer),
          Layer.provide(
            Layer.mergeAll(
              RequestRepositorySqlite.layer,
              DeliveryRepositorySqlite.layer,
              RoutingRepositorySqlite.layer,
              StatsRepositorySqlite.layer,
              PauseRepositorySqlite.layer,
            ),
          ),
          Layer.provide(
            Layer.mergeAll(
              DispatchQueueLive,
              ListenersLive,
              WakeupLive,
              RetryPolicyLive,
            ),
          ),
          Layer.provide(Layer.succeed(Database, db)),
          Layer.provide(SecureRandom.layerWebCrypto),
        ),
      );
      const requests = Context.get(services, Requests);
      const deliveries = Context.get(services, Deliveries);
      const deliveryReads = Context.get(services, DeliveryReads);
      const replays = Context.get(services, Replays);
      const sweep = Context.get(services, Sweep);
      const pauses = Context.get(services, Pauses);
      const routing = Context.get(services, Routing);
      const activity = Context.get(services, ActivityOverview);

      // The wake-up asked for through `Wakeup`, which the runtime calls as
      // `alarm`: one sweep, and a line for each kind of thing it did. A
      // failure is a defect, rethrown so Cloudflare runs the alarm again,
      // backing off between tries.
      const sweepOnAlarm = Effect.fn("Environment.alarm")(function* () {
        const swept = yield* sweep.run.pipe(Effect.orDie);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.sweep.requeued": swept.requeued.length,
          "durablehooks.sweep.offered": swept.offered.length,
          "durablehooks.sweep.given_up": swept.givenUp.length,
        });
        if (swept.requeued.length > 0) {
          yield* Effect.logInfo("sweep queued pending deliveries again", {
            count: swept.requeued.length,
          });
        }
        if (swept.offered.length > 0) {
          yield* Effect.logInfo("sweep told the listener of deliveries", {
            count: swept.offered.length,
          });
        }
        if (swept.givenUp.length > 0) {
          yield* Effect.logInfo("sweep failed deliveries no machine took", {
            count: swept.givenUp.length,
          });
        }
      });

      // One line each time an instance starts: in a log, a line between two
      // calls means the object was evicted in between, which is how the
      // integration tests know that an eviction they waited for happened.
      yield* Effect.logInfo(
        `environment object started: ${state.id.toString()}`,
      );

      // An alarm that was lost, or never set because the instance stopped
      // between storing a delivery and asking, is set again here.
      yield* sweep.schedule.pipe(
        Effect.catch((error) =>
          Effect.logError("could not schedule the sweep on start", error),
        ),
      );

      /**
       * Set by `purge`: from then on this instance answers as one
       * constructed from the marker does, until it is evicted.
       */
      let purged = false;
      const refuseIfPurged = <A, E, R>(
        live: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | EnvironmentGone, R> =>
        Effect.suspend((): Effect.Effect<A, E | EnvironmentGone, R> =>
          purged ? gone : live,
        );

      /**
       * Sends watchers what was written: after every call and handler that
       * can write to the change log, however it ended. Never fails, and
       * costs one `getWebSockets` when nobody watches.
       */
      const publish = Effect.suspend(() =>
        purged ? Effect.void : watchers.publish,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not send watchers the change log", cause),
        ),
        Effect.provideContext(runtime),
      );
      const published = <A, E, R>(
        call: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E, R> => Effect.ensuring(call, publish);

      return {
        // The runtime's handlers for the relay socket, which only the runtime
        // calls. Not type-checked against anything: see `RelaySockets.ts`.
        fetch: Effect.suspend(() =>
          purged ? goneHandlers.fetch : relay.fetch,
        ),
        webSocketMessage: (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) =>
          Effect.suspend(() =>
            purged
              ? goneHandlers.webSocketMessage(socket, message)
              : Effect.flatMap(watchers.isWatcher(socket), (watcher) =>
                  watcher
                    ? watchers.webSocketMessage(socket, message)
                    : // A listener's `Take` claims and its `Outcome` records.
                      published(
                        relay
                          .webSocketMessage(socket, message)
                          .pipe(Effect.provideService(Deliveries, deliveries)),
                      ),
                ),
          ),
        webSocketClose: relay.webSocketClose,
        webSocketError: relay.webSocketError,
        presence: () =>
          refuseIfPurged(relay.presence.pipe(Effect.flatMap(encodePresence))),
        alarm: () =>
          Effect.suspend(() =>
            purged ? goneHandlers.alarm() : published(sweepOnAlarm()),
          ),
        pause: () =>
          published(
            refuseIfPurged(pauses.pause.pipe(Effect.flatMap(encodeSince))),
          ),
        resume: () => published(refuseIfPurged(pauses.resume)),
        pausedSince: () =>
          refuseIfPurged(
            pauses.pausedSince.pipe(
              Effect.map(Option.getOrNull),
              Effect.flatMap(encodePausedSince),
            ),
          ),
        purge: () =>
          Effect.suspend(() => {
            // Before anything is awaited, so no call that comes after it
            // is answered from the storage being emptied.
            purged = true;
            return purgeStorage;
          }),
        receive: (input: unknown) =>
          published(
            refuseIfPurged(
              Effect.gen(function* () {
                const incoming = yield* decodeIncoming(input);
                // Where this webhook goes, and who sends it there, is routing's
                // answer, taken as it stands now. Who sends each delivery is
                // fixed with it; where it goes is read again when it is sent.
                const { definition } = yield* routing.current;
                const source = Option.getOrNull(sourceOf(incoming.path));
                const received = yield* requests.receive({
                  ...incoming,
                  source,
                  targets: targetsOf(definition, source),
                });
                return yield* encodeReceived(received);
              }),
            ),
          ),
        listRequests: (query: unknown) =>
          refuseIfPurged(
            decodeRequestsQuery(query).pipe(
              Effect.flatMap(requests.list),
              Effect.flatMap(encodeRequestPage),
            ),
          ),
        getRequest: (id: unknown) =>
          refuseIfPurged(
            decodeRequestId(id).pipe(
              Effect.flatMap(requests.get),
              Effect.flatMap(encodeRequest),
            ),
          ),
        requestDeliveries: (id: unknown) =>
          refuseIfPurged(
            decodeRequestId(id).pipe(
              Effect.flatMap(deliveryReads.ofRequest),
              Effect.flatMap(encodeDeliveryDetails),
            ),
          ),
        activity: (window: unknown) =>
          refuseIfPurged(
            decodeWindow(window).pipe(
              Effect.flatMap(activity.over),
              Effect.flatMap(encodeActivity),
            ),
          ),
        listDeliveries: (query: unknown) =>
          refuseIfPurged(
            decodeDeliveriesQuery(query).pipe(
              Effect.flatMap(deliveryReads.list),
              Effect.flatMap(encodeDeliveryPage),
            ),
          ),
        countDeliveries: (query: unknown) =>
          refuseIfPurged(
            decodeCountQuery(query).pipe(
              Effect.flatMap(deliveryReads.count),
              Effect.flatMap(encodeDeliveryCount),
            ),
          ),
        getDelivery: (id: unknown) =>
          refuseIfPurged(
            decodeDeliveryId(id).pipe(
              Effect.flatMap(deliveryReads.get),
              Effect.flatMap(encodeDeliveryDetail),
            ),
          ),
        claimDelivery: (id: unknown) =>
          published(
            refuseIfPurged(
              decodeDeliveryId(id).pipe(
                Effect.flatMap(deliveries.claim),
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.succeed(null),
                    onSome: encodeJob,
                  }),
                ),
              ),
            ),
          ),
        recordAttempt: (input: unknown) =>
          published(
            refuseIfPurged(
              decodeAttempt(input).pipe(
                // Only the dispatcher calls this; a machine reports over the
                // relay's socket.
                Effect.flatMap((attempt) =>
                  deliveries.recordAttempt(attempt, "dispatch"),
                ),
                Effect.flatMap(encodeDelivery),
              ),
            ),
          ),
        replayDelivery: (id: unknown) =>
          published(
            refuseIfPurged(
              decodeDeliveryId(id).pipe(
                Effect.flatMap(replays.replay),
                Effect.flatMap(encodeDelivery),
              ),
            ),
          ),
        replayDeliveries: (query: unknown) =>
          published(
            refuseIfPurged(
              decodeReplayQuery(query).pipe(
                Effect.flatMap(replays.replayMatching),
                Effect.flatMap(encodeReplayed),
              ),
            ),
          ),
        replayRequest: (id: unknown, destination: unknown) =>
          published(
            refuseIfPurged(
              Effect.gen(function* () {
                const requestId = yield* decodeRequestId(id);
                const only = yield* decodeDestinationName(destination);
                // Where the request goes now is routing's answer for the source
                // it came from, as for a webhook received now.
                const request = yield* requests.get(requestId);
                const { definition } = yield* routing.current;
                const targets = targetsOf(definition, request.source).filter(
                  (target) => only === null || target.destination === only,
                );
                const replayed = yield* replays.replayRequest({
                  id: requestId,
                  targets,
                });
                return yield* encodeDeliveries(replayed);
              }),
            ),
          ),
        applyRouting: (environmentId: unknown, definition: unknown) =>
          published(
            refuseIfPurged(
              Effect.all({
                environmentId: decodeEnvironmentId(environmentId),
                definition: decodeDefinition(definition),
              }).pipe(
                Effect.flatMap(routing.apply),
                Effect.flatMap(encodeRouting),
              ),
            ),
          ),
        getRouting: () =>
          refuseIfPurged(routing.current.pipe(Effect.flatMap(encodeRouting))),
      };
    });
  }),
);
