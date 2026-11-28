/**
 * What the adapter's tests run on: every use case, on the real repositories,
 * on a fresh in-memory SQLite database. Only the dispatch queue, the
 * listeners, the wake-up and where destinations point now are stand-ins,
 * and each records what it was given or is set by the test.
 */
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Destinations } from "@durablehooks/delivery/application/Destinations";
import {
  type DispatchMessage,
  DispatchQueue,
  DispatchQueueError,
} from "@durablehooks/delivery/application/DispatchQueue";
import { Listeners } from "@durablehooks/delivery/application/Listeners";
import { RetryPolicy } from "@durablehooks/delivery/application/RetryPolicy";
import {
  type ReceiveRequestInput,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { Wakeup } from "@durablehooks/delivery/application/Wakeup";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { defaultWaits } from "@durablehooks/delivery/domain/RetrySchedule";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Routing } from "@durablehooks/routing/application/Routing";
import {
  Context,
  DateTime,
  type Duration,
  Effect,
  Layer,
  Option,
  Ref,
} from "effect";
import { SecureRandom } from "effect/crypto";
import * as BunDatabase from "../src/BunDatabase.ts";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
import * as PauseRepositorySqlite from "../src/PauseRepositorySqlite.ts";
import * as RequestRepositorySqlite from "../src/RequestRepositorySqlite.ts";
import * as RoutingRepositorySqlite from "../src/RoutingRepositorySqlite.ts";
import * as StatsRepositorySqlite from "../src/StatsRepositorySqlite.ts";

/**
 * The dispatch queue of a test: what was queued, a switch to break it, and
 * what else happens while it is being waited on. A real queue is a call
 * outside the environment, and other calls to the environment run while
 * it is in flight; `meanwhile` is one of them.
 */
export class TestQueue extends Context.Service<
  TestQueue,
  {
    readonly messages: Ref.Ref<ReadonlyArray<DispatchMessage>>;
    readonly broken: Ref.Ref<boolean>;
    readonly meanwhile: Ref.Ref<Effect.Effect<void>>;
  }
>()("@durablehooks/sqlite/test/TestQueue") {
  static readonly layer = Layer.effect(
    TestQueue,
    Effect.all({
      messages: Ref.make<ReadonlyArray<DispatchMessage>>([]),
      broken: Ref.make(false),
      meanwhile: Ref.make<Effect.Effect<void>>(Effect.void),
    }),
  );
}

const DispatchQueueTest = Layer.effect(
  DispatchQueue,
  Effect.gen(function* () {
    const queue = yield* TestQueue;
    return DispatchQueue.of({
      enqueue: (messages) =>
        Effect.gen(function* () {
          yield* Effect.flatten(Ref.getAndSet(queue.meanwhile, Effect.void));
          if (yield* Ref.get(queue.broken)) {
            return yield* new DispatchQueueError({ cause: "queue is down" });
          }
          yield* Ref.update(queue.messages, (all) => [...all, ...messages]);
        }),
    });
  }),
);

/**
 * The listeners of a test: how many nudges were sent, and a switch for
 * whether a machine is listening to be told. Nobody is, at first.
 */
export class TestListeners extends Context.Service<
  TestListeners,
  {
    readonly nudges: Ref.Ref<number>;
    readonly listening: Ref.Ref<boolean>;
  }
>()("@durablehooks/sqlite/test/TestListeners") {
  static readonly layer = Layer.effect(
    TestListeners,
    Effect.all({ nudges: Ref.make(0), listening: Ref.make(false) }),
  );
}

const ListenersTest = Layer.effect(
  Listeners,
  Effect.gen(function* () {
    const listeners = yield* TestListeners;
    return Listeners.of({
      nudge: Ref.update(listeners.nudges, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(listeners.listening)),
      ),
    });
  }),
);

/** The wake-up of a test: the time asked for, kept as the object would. */
export class TestWakeup extends Context.Service<
  TestWakeup,
  { readonly at: Ref.Ref<Option.Option<DateTime.Utc>> }
>()("@durablehooks/sqlite/test/TestWakeup") {
  static readonly layer = Layer.effect(
    TestWakeup,
    Effect.map(Ref.make(Option.none<DateTime.Utc>()), (at) => ({ at })),
  );
}

const WakeupTest = Layer.effect(
  Wakeup,
  Effect.gen(function* () {
    const wakeup = yield* TestWakeup;
    return Wakeup.of({
      noLaterThan: (time) =>
        Ref.update(wakeup.at, (set) =>
          Option.isSome(set) && DateTime.isLessThanOrEqualTo(set.value, time)
            ? set
            : Option.some(time),
        ),
      cancel: Ref.set(wakeup.at, Option.none()),
    });
  }),
);

/**
 * Where each destination points now, as routing would say: keyed by name.
 * Empty at first, as if routing had none of them: a delivery then keeps
 * what it was created with.
 */
export class TestDestinations extends Context.Service<
  TestDestinations,
  { readonly current: Ref.Ref<ReadonlyMap<string, DeliveryTarget>> }
>()("@durablehooks/sqlite/test/TestDestinations") {
  static readonly layer = Layer.effect(
    TestDestinations,
    Effect.map(
      Ref.make<ReadonlyMap<string, DeliveryTarget>>(new Map()),
      (current) => ({ current }),
    ),
  );
}

const DestinationsTest = Layer.effect(
  Destinations,
  Effect.gen(function* () {
    const destinations = yield* TestDestinations;
    return Destinations.of({
      find: (name) =>
        Effect.map(Ref.get(destinations.current), (current) =>
          Option.fromNullishOr(current.get(name)),
        ),
    });
  }),
);

const Repositories = Layer.mergeAll(
  RequestRepositorySqlite.layer,
  DeliveryRepositorySqlite.layer,
  RoutingRepositorySqlite.layer,
  StatsRepositorySqlite.layer,
  PauseRepositorySqlite.layer,
);

/**
 * A fresh, migrated, in-memory database and every use case on top of it,
 * retrying on these waits.
 */
export const testLayerWith = (waits: ReadonlyArray<Duration.Duration>) =>
  Layer.mergeAll(
    Requests.layer,
    Deliveries.layer,
    DeliveryReads.layer,
    Replays.layer,
    Pauses.layer,
    Routing.layer,
    ActivityOverview.layer,
  ).pipe(
    // Resuming asks the sweep for its wake-up, so it is one sweep for both.
    Layer.provideMerge(Sweep.layer),
    Layer.provide(Repositories),
    Layer.provide(
      Layer.mergeAll(
        DispatchQueueTest,
        ListenersTest,
        WakeupTest,
        DestinationsTest,
        RetryPolicy.layerWith(waits),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        TestQueue.layer,
        TestListeners.layer,
        TestWakeup.layer,
        TestDestinations.layer,
      ),
    ),
    Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
    Layer.provide(SecureRandom.layerWebCrypto),
  );

/** The test layer on the default retry schedule. */
export const TestLayer = testLayerWith(defaultWaits);

export const environmentId = EnvironmentId.make(
  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
);

export const receiveInput = (
  overrides: Partial<ReceiveRequestInput> = {},
): ReceiveRequestInput => ({
  environmentId,
  method: "POST",
  path: "/stripe",
  source: "stripe",
  query: "attempt=1",
  headers: { "content-type": "application/json", "x-signature": "abc" },
  body: new TextEncoder().encode('{"type":"payment_intent.succeeded"}'),
  targets: [],
  ...overrides,
});
