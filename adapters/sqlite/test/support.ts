/**
 * What the adapter's tests run on: every use case, on the real repositories,
 * on a fresh in-memory SQLite database. Only the dispatch queue, the
 * listeners, the wake-ups, where destinations point now, where usage
 * reports go and the database's size are stand-ins, and each records what
 * it was given or is set by the test.
 *
 * Signing a delivery as it is handed out is a stand-in here too
 * (`TestSigning`), which sets no headers unless a test says so.
 * `SignedTestLayer` hands deliveries out with the real `Signing` instead,
 * joined to routing as the environment object joins them.
 *
 * Secrets have a layer of their own (`SecretsTestLayer`): the real
 * repository and the real cipher (`AeadCipher`, AES-256-GCM), on a key the
 * test can make unreadable, with crypto that answers at once
 * (`CryptoAtOnce`), since the tests move the clock.
 */
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { IssueListener } from "@durablehooks/delivery/application/IssueListener";
import { Issues } from "@durablehooks/delivery/application/Issues";
import type { IssueEvent } from "@durablehooks/delivery/domain/IssueEvent";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Cancels } from "@durablehooks/delivery/application/Cancels";
import { Pruning } from "@durablehooks/delivery/application/Pruning";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { DatabaseSize } from "@durablehooks/delivery/application/DatabaseSize";
import { Limiting } from "@durablehooks/delivery/application/Limiting";
import { DeliverySigning } from "@durablehooks/delivery/application/DeliverySigning";
import { Destinations } from "@durablehooks/delivery/application/Destinations";
import {
  type DispatchMessage,
  DispatchQueue,
  DispatchQueueError,
} from "@durablehooks/delivery/application/DispatchQueue";
import { Listeners } from "@durablehooks/delivery/application/Listeners";
import { RetentionPolicy } from "@durablehooks/delivery/application/RetentionPolicy";
import { RetentionWakeup } from "@durablehooks/delivery/application/RetentionWakeup";
import { RetryPolicy } from "@durablehooks/delivery/application/RetryPolicy";
import {
  type ReceiveRequestInput,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { Timelines } from "@durablehooks/delivery/application/Timelines";
import { Wakeup } from "@durablehooks/delivery/application/Wakeup";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { Headers } from "@durablehooks/delivery/domain/ReceivedRequest";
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
  Result,
  Schema,
} from "effect";
import { sql } from "drizzle-orm";
import { SecureRandom } from "effect/crypto";
import * as AeadCipher from "@durablehooks/secrets-store/AeadCipher";
import {
  Cipher,
  SecretsKeyUnavailable,
} from "@durablehooks/signatures/application/Cipher";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { Signing } from "@durablehooks/signatures/application/Signing";
import { TestEvents } from "@durablehooks/signatures/application/TestEvents";
import {
  schemeOf,
  Verification,
} from "@durablehooks/signatures/application/Verification";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import * as BunDatabase from "../src/BunDatabase.ts";
import { Database } from "../src/Database.ts";
import * as SecretRepositorySqlite from "../src/SecretRepositorySqlite.ts";
import * as DeliveryHistorySqlite from "../src/DeliveryHistorySqlite.ts";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
import * as IssueRepositorySqlite from "../src/IssueRepositorySqlite.ts";
import * as LimitsRepositorySqlite from "../src/LimitsRepositorySqlite.ts";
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
 * Signing in a test: the headers it sets (none, at first), how many times
 * it was asked, a switch to fail, and what else happens while it is being
 * waited on. Signing waits on WebCrypto and the secrets key, and other
 * calls to the environment can run meanwhile; `meanwhile` is one of them,
 * run once, at the next hand-out.
 */
export class TestSigning extends Context.Service<
  TestSigning,
  {
    readonly headers: Ref.Ref<Headers>;
    readonly asked: Ref.Ref<number>;
    readonly broken: Ref.Ref<boolean>;
    readonly meanwhile: Ref.Ref<Effect.Effect<void>>;
  }
>()("@durablehooks/sqlite/test/TestSigning") {
  static readonly layer = Layer.effect(
    TestSigning,
    Effect.all({
      headers: Ref.make<Headers>({}),
      asked: Ref.make(0),
      broken: Ref.make(false),
      meanwhile: Ref.make<Effect.Effect<void>>(Effect.void),
    }),
  );
}

const DeliverySigningTest = Layer.effect(
  DeliverySigning,
  Effect.gen(function* () {
    const signing = yield* TestSigning;
    return DeliverySigning.of({
      headers: ({ delivery }) =>
        Effect.gen(function* () {
          yield* Ref.update(signing.asked, (count) => count + 1);
          yield* Effect.flatten(Ref.getAndSet(signing.meanwhile, Effect.void));
          if (yield* Ref.get(signing.broken)) {
            return yield* new SigningUnavailable({
              deliveryId: delivery.id,
              message: "The secrets key could not be read.",
            });
          }
          // Each shown as it is: a stand-in signs nothing.
          const headers = yield* Ref.get(signing.headers);
          return {
            headers,
            added: Object.entries(headers).map(([name, value]) => ({
              _tag: "Shown" as const,
              name,
              value,
            })),
          };
        }),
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

/**
 * Retention in a test: how long history is kept, `None` (kept for good)
 * at first, as with the setting unset; set by the test.
 */
export class TestRetention extends Context.Service<
  TestRetention,
  { readonly keep: Ref.Ref<Option.Option<Duration.Duration>> }
>()("@durablehooks/sqlite/test/TestRetention") {
  static readonly layer = Layer.effect(
    TestRetention,
    Effect.map(Ref.make(Option.none<Duration.Duration>()), (keep) => ({
      keep,
    })),
  );
}

/**
 * The object's policy, with the test's retention as the deployment's: the
 * limits told win over it, as they do in the object.
 */
const RetentionPolicyTest = Layer.unwrap(
  Effect.map(Effect.service(TestRetention), (retention) =>
    RetentionPolicy.told(Ref.get(retention.keep)),
  ),
);

/**
 * Pruning's wake-up in a test: the earliest time asked for, kept as the
 * object would, and every time asked for, in order.
 */
export class TestRetentionWakeup extends Context.Service<
  TestRetentionWakeup,
  {
    readonly at: Ref.Ref<Option.Option<DateTime.Utc>>;
    readonly asked: Ref.Ref<ReadonlyArray<DateTime.Utc>>;
    /** Set, asking dies, as a storage write that was refused does. */
    readonly broken: Ref.Ref<boolean>;
  }
>()("@durablehooks/sqlite/test/TestRetentionWakeup") {
  static readonly layer = Layer.effect(
    TestRetentionWakeup,
    Effect.all({
      at: Ref.make(Option.none<DateTime.Utc>()),
      asked: Ref.make<ReadonlyArray<DateTime.Utc>>([]),
      broken: Ref.make(false),
    }),
  );
}

const RetentionWakeupTest = Layer.effect(
  RetentionWakeup,
  Effect.gen(function* () {
    const wakeup = yield* TestRetentionWakeup;
    return RetentionWakeup.of({
      noLaterThan: (time) =>
        Effect.flatMap(Ref.get(wakeup.broken), (broken) =>
          broken
            ? Effect.die("the wake-up could not be written")
            : Effect.andThen(
                Ref.update(wakeup.asked, (all) => [...all, time]),
                Ref.update(wakeup.at, (set) =>
                  Option.isSome(set) &&
                  DateTime.isLessThanOrEqualTo(set.value, time)
                    ? set
                    : Option.some(time),
                ),
              ),
        ),
    });
  }),
);

/** What the issues' listener of a test was told, in order. */
export class TestIssueListener extends Context.Service<
  TestIssueListener,
  { readonly heard: Ref.Ref<ReadonlyArray<IssueEvent>> }
>()("@durablehooks/sqlite/test/TestIssueListener") {
  static readonly layer = Layer.effect(
    TestIssueListener,
    Effect.map(Ref.make<ReadonlyArray<IssueEvent>>([]), (heard) => ({
      heard,
    })),
  );
}

const IssueListenerTest = Layer.effect(
  IssueListener,
  Effect.gen(function* () {
    const listener = yield* TestIssueListener;
    return IssueListener.of({
      heard: (events) =>
        Ref.update(listener.heard, (all) => [...all, ...events]),
    });
  }),
);

/**
 * The database's size in a test: set by the test, `null` if unreadable.
 * With `perRequest` set, retention reads it instead as that many bytes for
 * each request stored, so deleting requests shrinks it.
 */
export class TestStorageSize extends Context.Service<
  TestStorageSize,
  {
    readonly bytes: Ref.Ref<number | null>;
    readonly perRequest: Ref.Ref<number | null>;
  }
>()("@durablehooks/sqlite/test/TestStorageSize") {
  static readonly layer = Layer.effect(
    TestStorageSize,
    Effect.all({
      bytes: Ref.make<number | null>(4096),
      perRequest: Ref.make<number | null>(null),
    }),
  );
}

const StorageSizeTest = Layer.effect(
  StorageSize,
  Effect.gen(function* () {
    const size = yield* TestStorageSize;
    return StorageSize.of({ bytes: Ref.get(size.bytes) });
  }),
);

/**
 * The delivery context's reading of the size: the same as usage's, or
 * `perRequest` bytes for each request stored.
 */
const DatabaseSizeTest = Layer.effect(
  DatabaseSize,
  Effect.gen(function* () {
    const size = yield* TestStorageSize;
    const db = yield* Database;
    return DatabaseSize.of({
      bytes: Effect.gen(function* () {
        const perRequest = yield* Ref.get(size.perRequest);
        if (perRequest === null) {
          return yield* Ref.get(size.bytes);
        }
        const rows = yield* db
          .all<{ readonly n: number }>(sql`SELECT count(*) AS n FROM requests`)
          .pipe(Effect.orDie);
        return (rows[0]?.n ?? 0) * perRequest;
      }),
    });
  }),
);

const Repositories = Layer.mergeAll(
  DeliveryHistorySqlite.layer,
  RequestRepositorySqlite.layer,
  DeliveryRepositorySqlite.layer,
  IssueRepositorySqlite.layer,
  RoutingRepositorySqlite.layer,
  StatsRepositorySqlite.layer,
  PauseRepositorySqlite.layer,
  MeterRepositorySqlite.layer,
  LimitsRepositorySqlite.layer,
);

/**
 * A fresh, migrated, in-memory database and every use case on top of it,
 * retrying on these waits, reporting usage on the default flush schedule
 * with these parts replaced, and pruning for size past `ceilingBytes`
 * (8 GB unless said).
 */
export const testLayerWith = (
  waits: ReadonlyArray<Duration.Duration>,
  flush: Partial<FlushSchedule> = {},
  options: { readonly ceilingBytes?: number } = {},
) =>
  Layer.mergeAll(
    Requests.layer,
    Deliveries.layer,
    DeliveryReads.layer,
    Replays.layer,
    Cancels.layer,
    Rechecks.layer,
    Pauses.layer,
    Timelines.layer,
    Routing.layer,
    ActivityOverview.layer,
    Metering.layer,
    Issues.layer,
    Limiting.layer.pipe(
      Layer.provideMerge(
        options.ceilingBytes === undefined
          ? Pruning.layer
          : Pruning.layerWith({ ceilingBytes: options.ceilingBytes }),
      ),
    ),
  ).pipe(
    // Resuming asks the sweep for its wake-up, so it is one sweep for both.
    Layer.provideMerge(Sweep.layer),
    // Retention reads the limits from the same repository they are kept in.
    Layer.provide(RetentionPolicyTest),
    // The repositories too, so a test can read what was stored.
    Layer.provideMerge(Repositories),
    Layer.provide(
      Layer.mergeAll(
        DispatchQueueTest,
        ListenersTest,
        WakeupTest,
        DestinationsTest,
        DeliverySigningTest,
        RetryPolicy.layerWith(waits),
        UsageReportsTest,
        UsageWakeupTest,
        StorageSizeTest,
        IssueListenerTest,
        FlushPolicy.layerWith(flush),
        RetentionWakeupTest,
        DatabaseSizeTest,
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        TestQueue.layer,
        TestListeners.layer,
        TestWakeup.layer,
        TestDestinations.layer,
        TestSigning.layer,
        TestUsageReports.layer,
        TestUsageWakeup.layer,
        TestStorageSize.layer,
        TestIssueListener.layer,
        TestRetention.layer,
        TestRetentionWakeup.layer,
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

/**
 * A version of the test's secrets key: version 1 is `testSecretsKey`, and
 * each other is 32 bytes of its own, so no two versions are one key.
 */
export const testKeyOf = (version: number) =>
  version === 1 ? testSecretsKey : new Uint8Array(32).fill(100 + version);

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
 * The real cipher on the test's keys: `versions` bound, sealing with
 * `sealing`, each read only while `TestSecretsKey` says the key can be.
 * Encrypting yields first, as WebCrypto would make a real one wait, so two
 * calls at once both read before either writes, as they can in an object.
 */
export const cipherOn = (options: {
  readonly versions: ReadonlyArray<number>;
  readonly sealing: number;
}) =>
  Layer.effect(
    Cipher,
    Effect.gen(function* () {
      const key = yield* TestSecretsKey;
      const read = (version: number) =>
        Effect.flatMap(Ref.get(key.readable), (readable) =>
          readable
            ? Effect.succeed(Redacted.make(testKeyOf(version)))
            : Effect.fail(
                new SecretsKeyUnavailable({
                  message: "The key is unreadable.",
                }),
              ),
        );
      const cipher = yield* AeadCipher.make({
        sealing: options.sealing,
        reads: new Map(
          options.versions.map((version) => [version, read(version)]),
        ),
      });
      return Cipher.of({
        encrypt: (address, secret) =>
          Effect.andThen(Effect.yieldNow, cipher.encrypt(address, secret)),
        decrypt: cipher.decrypt,
        sealingVersion: cipher.sealingVersion,
      });
    }),
  );

/** The cipher of most tests: version 1 alone. */
const CipherTest = cipherOn({ versions: [1], sealing: 1 });

/** `Secrets` on a fresh, migrated, in-memory database, and the repository. */
export const SecretsTestLayer = Secrets.layer.pipe(
  Layer.provideMerge(SecretRepositorySqlite.layer),
  Layer.provide(CipherTest),
  Layer.provideMerge(TestSecretsKey.layer),
  Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
  Layer.provideMerge(CryptoAtOnce),
);

/**
 * The delivery context's `DeliverySigning`, answered by the real `Signing`
 * from routing in force, as `EnvironmentCore.ts` answers it: the source's
 * scheme as routing has it now, the verdict stored with the request.
 */
const DeliverySigningJoin = Layer.effect(
  DeliverySigning,
  Effect.gen(function* () {
    const routing = yield* Routing;
    const signing = yield* Signing;
    return DeliverySigning.of({
      headers: ({ delivery, request, at }) =>
        Effect.gen(function* () {
          const { definition } = yield* routing.current;
          const source = request.source;
          const scheme =
            source !== null && Schema.is(SourceName)(source)
              ? Result.getOrThrow(schemeOf(source, definition.verifyOf(source)))
              : undefined;
          const made = yield* signing.headers({
            environmentId: request.environmentId,
            destination: delivery.destination,
            deliveryId: delivery.id,
            request: { headers: request.headers, body: request.body },
            source,
            scheme,
            verdict:
              request.verification === null
                ? null
                : {
                    status: request.verification.status,
                    scheme: request.verification.scheme,
                  },
            at,
          });
          return { headers: made.headers, added: made.added };
        }).pipe(
          Effect.mapError(
            (error) =>
              new SigningUnavailable({
                deliveryId: delivery.id,
                message: `The delivery could not be signed (${error._tag}).`,
              }),
          ),
        ),
    });
  }),
);

/**
 * The use cases with deliveries signed for real as they are handed out,
 * and test events signed for real (`TestEvents`):
 * the secrets through the real cipher on the test's key, in the same
 * database as the deliveries, and routing for the sources' schemes. No
 * retries, so a failed attempt fails.
 */
export const SignedTestLayer = Layer.mergeAll(
  Requests.layer,
  Deliveries.layer,
  DeliveryReads.layer,
  Replays.layer,
  Cancels.layer,
  Rechecks.layer,
  Pauses.layer,
  Timelines.layer,
).pipe(
  Layer.provideMerge(DeliverySigningJoin),
  Layer.provideMerge(Signing.layer),
  Layer.provideMerge(TestEvents.layer),
  Layer.provideMerge(Verification.layer),
  Layer.provideMerge(Secrets.layer),
  Layer.provideMerge(SecretRepositorySqlite.layer),
  Layer.provideMerge(Sweep.layer),
  Layer.provideMerge(Routing.layer),
  Layer.provideMerge(Repositories),
  Layer.provide(
    Layer.mergeAll(
      DispatchQueueTest,
      ListenersTest,
      WakeupTest,
      DestinationsTest,
      RetryPolicy.layerWith([]),
      UsageReportsTest,
      UsageWakeupTest,
      StorageSizeTest,
      IssueListener.none,
      FlushPolicy.layerWith({}),
      CipherTest,
      RetentionPolicy.layer,
      RetentionWakeupTest,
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
      TestSecretsKey.layer,
      TestRetentionWakeup.layer,
    ),
  ),
  Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
  Layer.provideMerge(CryptoAtOnce),
);
