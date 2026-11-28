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
import { Database } from "@durablehooks/sqlite/Database";
import * as DeliveryRepositorySqlite from "@durablehooks/sqlite/DeliveryRepositorySqlite";
import { migrationsFromWorkspaceRoot } from "@durablehooks/sqlite/migrations";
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
import { DeliveryDispatch } from "./DispatchQueueResource.ts";
import * as RelaySockets from "./RelaySockets.ts";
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
      // Runs when an instance wakes, before it answers any call: pending
      // migrations are applied to this instance's own database first.
      const db = yield* Drizzle.DurableObject({ migrations, relations });
      // Captured here so the queue adapter needs nothing from its caller.
      const runtime = yield* Effect.context<RuntimeContext>();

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

      // An object has one alarm, so the wake-up is that alarm: moved
      // earlier when asked, never later.
      const WakeupLive = Layer.succeed(
        Wakeup,
        Wakeup.of({
          noLaterThan: (time) =>
            Effect.gen(function* () {
              const at = DateTime.toEpochMillis(time);
              const set = yield* state.storage.getAlarm();
              if (set === null || set > at) {
                yield* state.storage.setAlarm(at);
              }
            }).pipe(Effect.provideContext(runtime)),
        }),
      );

      // The relay's socket: its own module, beside the typed calls.
      const relay = yield* RelaySockets.make(state);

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
          Sweep.layer,
          ActivityOverview.layer,
        ).pipe(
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
      const routing = Context.get(services, Routing);
      const activity = Context.get(services, ActivityOverview);

      // The wake-up asked for through `Wakeup`, which the runtime calls as
      // `alarm`: one sweep, and a line for each kind of thing it did. A
      // failure is a defect, rethrown so Cloudflare runs the alarm again,
      // backing off between tries.
      const alarm = Effect.fn("Environment.alarm")(function* () {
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

      return {
        // The runtime's handlers for the relay socket, which only the runtime
        // calls. Not type-checked against anything: see `RelaySockets.ts`.
        fetch: relay.fetch,
        webSocketMessage: (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) =>
          relay
            .webSocketMessage(socket, message)
            .pipe(Effect.provideService(Deliveries, deliveries)),
        webSocketClose: relay.webSocketClose,
        webSocketError: relay.webSocketError,
        presence: () => relay.presence.pipe(Effect.flatMap(encodePresence)),
        alarm,
        receive: (input: unknown) =>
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
        listRequests: (query: unknown) =>
          decodeRequestsQuery(query).pipe(
            Effect.flatMap(requests.list),
            Effect.flatMap(encodeRequestPage),
          ),
        getRequest: (id: unknown) =>
          decodeRequestId(id).pipe(
            Effect.flatMap(requests.get),
            Effect.flatMap(encodeRequest),
          ),
        requestDeliveries: (id: unknown) =>
          decodeRequestId(id).pipe(
            Effect.flatMap(deliveryReads.ofRequest),
            Effect.flatMap(encodeDeliveryDetails),
          ),
        activity: (window: unknown) =>
          decodeWindow(window).pipe(
            Effect.flatMap(activity.over),
            Effect.flatMap(encodeActivity),
          ),
        listDeliveries: (query: unknown) =>
          decodeDeliveriesQuery(query).pipe(
            Effect.flatMap(deliveryReads.list),
            Effect.flatMap(encodeDeliveryPage),
          ),
        countDeliveries: (query: unknown) =>
          decodeCountQuery(query).pipe(
            Effect.flatMap(deliveryReads.count),
            Effect.flatMap(encodeDeliveryCount),
          ),
        getDelivery: (id: unknown) =>
          decodeDeliveryId(id).pipe(
            Effect.flatMap(deliveryReads.get),
            Effect.flatMap(encodeDeliveryDetail),
          ),
        claimDelivery: (id: unknown) =>
          decodeDeliveryId(id).pipe(
            Effect.flatMap(deliveries.claim),
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed(null),
                onSome: encodeJob,
              }),
            ),
          ),
        recordAttempt: (input: unknown) =>
          decodeAttempt(input).pipe(
            // Only the dispatcher calls this; a machine reports over the
            // relay's socket.
            Effect.flatMap((attempt) =>
              deliveries.recordAttempt(attempt, "dispatch"),
            ),
            Effect.flatMap(encodeDelivery),
          ),
        replayDelivery: (id: unknown) =>
          decodeDeliveryId(id).pipe(
            Effect.flatMap(replays.replay),
            Effect.flatMap(encodeDelivery),
          ),
        replayDeliveries: (query: unknown) =>
          decodeReplayQuery(query).pipe(
            Effect.flatMap(replays.replayMatching),
            Effect.flatMap(encodeReplayed),
          ),
        replayRequest: (id: unknown, destination: unknown) =>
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
        applyRouting: (environmentId: unknown, definition: unknown) =>
          Effect.all({
            environmentId: decodeEnvironmentId(environmentId),
            definition: decodeDefinition(definition),
          }).pipe(Effect.flatMap(routing.apply), Effect.flatMap(encodeRouting)),
        getRouting: () => routing.current.pipe(Effect.flatMap(encodeRouting)),
      };
    });
  }),
);
