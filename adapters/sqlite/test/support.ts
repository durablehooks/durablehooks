/**
 * What the adapter's tests run on: every use case, on the real repositories,
 * on a fresh in-memory SQLite database. Only the dispatch queue, the
 * listeners, the wake-ups, where destinations point now, where usage
 * reports go and the database's size are stand-ins, and each records what
 * it was given or is set by the test.
 *
 * Secrets have a layer of their own (`SecretsTestLayer`): the real
 * repository and the real cipher (`AeadCipher`, AES-256-GCM), on a key the
 * test can make unreadable, with crypto that answers at once
 * (`CryptoAtOnce`), since the tests move the clock.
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
import { FlushPolicy } from "@durablehooks/usage/application/FlushPolicy";
import { Metering } from "@durablehooks/usage/application/Metering";
import { StorageSize } from "@durablehooks/usage/application/StorageSize";
import {
  UsageReports,
  UsageReportsError,
} from "@durablehooks/usage/application/UsageReports";
import { UsageWakeup } from "@durablehooks/usage/application/UsageWakeup";
import type { FlushSchedule } from "@durablehooks/usage/domain/FlushSchedule";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import {
  Context,
  DateTime,
  type Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
} from "effect";
import { SecureRandom } from "effect/crypto";
import * as AeadCipher from "@durablehooks/secrets-store/AeadCipher";
import {
  Cipher,
  SecretsKeyUnavailable,
} from "@durablehooks/signatures/application/Cipher";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import * as BunDatabase from "../src/BunDatabase.ts";
import * as SecretRepositorySqlite from "../src/SecretRepositorySqlite.ts";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
import * as MeterRepositorySqlite from "../src/MeterRepositorySqlite.ts";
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

/**
 * Where a test's usage reports go: every report sent, in order, and a
 * switch to refuse them.
 */
export class TestUsageReports extends Context.Service<
  TestUsageReports,
  {
    readonly sent: Ref.Ref<ReadonlyArray<UsageReport>>;
    readonly broken: Ref.Ref<boolean>;
  }
>()("@durablehooks/sqlite/test/TestUsageReports") {
  static readonly layer = Layer.effect(
    TestUsageReports,
    Effect.all({
      sent: Ref.make<ReadonlyArray<UsageReport>>([]),
      broken: Ref.make(false),
    }),
  );
}

const UsageReportsTest = Layer.effect(
  UsageReports,
  Effect.gen(function* () {
    const reports = yield* TestUsageReports;
    return UsageReports.of({
      send: (sent) =>
        Effect.gen(function* () {
          if (yield* Ref.get(reports.broken)) {
            return yield* new UsageReportsError({ cause: "queue is down" });
          }
          yield* Ref.update(reports.sent, (all) => [...all, ...sent]);
        }),
    });
  }),
);

/**
 * Metering's wake-up in a test: the earliest time asked for, kept as the
 * object would, and every time asked for, in order.
 */
export class TestUsageWakeup extends Context.Service<
  TestUsageWakeup,
  {
    readonly at: Ref.Ref<Option.Option<DateTime.Utc>>;
    readonly asked: Ref.Ref<ReadonlyArray<DateTime.Utc>>;
  }
>()("@durablehooks/sqlite/test/TestUsageWakeup") {
  static readonly layer = Layer.effect(
    TestUsageWakeup,
    Effect.all({
      at: Ref.make(Option.none<DateTime.Utc>()),
      asked: Ref.make<ReadonlyArray<DateTime.Utc>>([]),
    }),
  );
}

const UsageWakeupTest = Layer.effect(
  UsageWakeup,
  Effect.gen(function* () {
    const wakeup = yield* TestUsageWakeup;
    return UsageWakeup.of({
      noLaterThan: (time) =>
        Effect.andThen(
          Ref.update(wakeup.asked, (all) => [...all, time]),
          Ref.update(wakeup.at, (set) =>
            Option.isSome(set) && DateTime.isLessThanOrEqualTo(set.value, time)
              ? set
              : Option.some(time),
          ),
        ),
    });
  }),
);

/** The database's size in a test: set by the test, `null` if unreadable. */
export class TestStorageSize extends Context.Service<
  TestStorageSize,
  { readonly bytes: Ref.Ref<number | null> }
>()("@durablehooks/sqlite/test/TestStorageSize") {
  static readonly layer = Layer.effect(
    TestStorageSize,
    Effect.map(Ref.make<number | null>(4096), (bytes) => ({ bytes })),
  );
}

const StorageSizeTest = Layer.effect(
  StorageSize,
  Effect.gen(function* () {
    const size = yield* TestStorageSize;
    return StorageSize.of({ bytes: Ref.get(size.bytes) });
  }),
);

const Repositories = Layer.mergeAll(
  RequestRepositorySqlite.layer,
  DeliveryRepositorySqlite.layer,
  RoutingRepositorySqlite.layer,
  StatsRepositorySqlite.layer,
  PauseRepositorySqlite.layer,
  MeterRepositorySqlite.layer,
);

/**
 * A fresh, migrated, in-memory database and every use case on top of it,
 * retrying on these waits, and reporting usage on the default flush
 * schedule with these parts replaced.
 */
export const testLayerWith = (
  waits: ReadonlyArray<Duration.Duration>,
  flush: Partial<FlushSchedule> = {},
) =>
  Layer.mergeAll(
    Requests.layer,
    Deliveries.layer,
    DeliveryReads.layer,
    Replays.layer,
    Pauses.layer,
    Routing.layer,
    ActivityOverview.layer,
    Metering.layer,
  ).pipe(
    // Resuming asks the sweep for its wake-up, so it is one sweep for both.
    Layer.provideMerge(Sweep.layer),
    // The repositories too, so a test can read what was stored.
    Layer.provideMerge(Repositories),
    Layer.provide(
      Layer.mergeAll(
        DispatchQueueTest,
        ListenersTest,
        WakeupTest,
        DestinationsTest,
        RetryPolicy.layerWith(waits),
        UsageReportsTest,
        UsageWakeupTest,
        StorageSizeTest,
        FlushPolicy.layerWith(flush),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        TestQueue.layer,
        TestListeners.layer,
        TestWakeup.layer,
        TestDestinations.layer,
        TestUsageReports.layer,
        TestUsageWakeup.layer,
        TestStorageSize.layer,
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
  verification: null,
  test: false,
  ...overrides,
});

/** The secrets key of a test: 32 bytes, all sevens. */
export const testSecretsKey = new Uint8Array(32).fill(7);

/** Whether the test's secrets key can be read: it can, at first. */
export class TestSecretsKey extends Context.Service<
  TestSecretsKey,
  { readonly readable: Ref.Ref<boolean> }
>()("@durablehooks/sqlite/test/TestSecretsKey") {
  static readonly layer = Layer.effect(
    TestSecretsKey,
    Effect.map(Ref.make(true), (readable) => ({ readable })),
  );
}

/**
 * The real cipher on the test's key. Encrypting yields first, as WebCrypto
 * would make a real one wait, so two calls at once both read before either
 * writes, as they can in an object.
 */
const CipherTest = Layer.effect(
  Cipher,
  Effect.gen(function* () {
    const key = yield* TestSecretsKey;
    const cipher = yield* AeadCipher.make(
      Effect.flatMap(Ref.get(key.readable), (readable) =>
        readable
          ? Effect.succeed(Redacted.make(testSecretsKey))
          : Effect.fail(
              new SecretsKeyUnavailable({ message: "The key is unreadable." }),
            ),
      ),
    );
    return Cipher.of({
      encrypt: (address, secret) =>
        Effect.andThen(Effect.yieldNow, cipher.encrypt(address, secret)),
      decrypt: cipher.decrypt,
    });
  }),
);

/** `Secrets` on a fresh, migrated, in-memory database, and the repository. */
export const SecretsTestLayer = Secrets.layer.pipe(
  Layer.provideMerge(SecretRepositorySqlite.layer),
  Layer.provide(CipherTest),
  Layer.provideMerge(TestSecretsKey.layer),
  Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
  Layer.provideMerge(CryptoAtOnce),
);
