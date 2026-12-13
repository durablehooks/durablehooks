/**
 * One environment object, built from the real `EnvironmentCore` in Bun, and
 * the dispatcher beside it, for tests of what the object decides: its
 * rules, its counts, what it answers and what it sends, with time moved on
 * the `TestClock` and nothing waiting on the wall clock.
 *
 * What is real: the core, its database (Bun's SQLite in memory, with the
 * committed migrations and the 100 bound values a statement of the
 * object's SQLite allows, `BunDatabase`), the alarm's rules (`Alarm.ts`),
 * the client every Worker calls it through (`EnvironmentClient.make`), the
 * dispatcher's handling of a message (`Dispatch.ts`) and the sender
 * (`HttpSender`). What stands in: the runtime's storage, alarm, sockets and
 * queues (`ObjectPorts.ts`, the sockets in `Sockets.ts`), the boundary
 * between a Worker and the object (`Wire.ts`), and the destinations
 * (`Destinations.ts`). The secrets keys
 * are the development keys a local stack uses, and the crypto answers at
 * once (`CryptoAtOnce`), so nothing a test runs waits on WebCrypto while
 * the clock moves.
 *
 * Things happen only when a test lets them: a call answers, and what it
 * queued is sent when the test drains (`drain`), moves the clock
 * (`advance`), or waits for a delivery to settle (`settled`). Moving the
 * clock fires the object's alarm each time the clock reaches it, as the
 * runtime does, and sends whatever that queued, in order, until the time
 * asked for. A send that waits on a destination (one that hangs, or that
 * the test holds) is left waiting while everything else goes on.
 *
 * Calls run one at a time: each call, alarm and socket handler holds the
 * object (`gate`) until it ends, and the crypto answers at once, so two
 * calls never interleave here as workerd lets them while WebCrypto or a
 * queue is awaited. A rule about such a race is not proven on the
 * harness: it is tested where the interleaving is made on purpose, in
 * `adapters/sqlite/test` ("The sweep, while the queue is waited on" in
 * `Deliveries.test.ts`, "A hand-out while signing is waited on, on
 * SQLite" in `Signing.test.ts`, and `Reseal.test.ts`), and a new one goes
 * there too.
 *
 * The relay's sockets (`relay`) are opened as the API Worker opens them:
 * an upgrade passed to the object's `fetch` with the principal it let in
 * (`PrincipalHeader.ts`), `Anyone` unless said, as with sign-in off. Each
 * gives the test the socket's client, which reads what the object sent and
 * sends, closes and cuts as a machine or a watcher does. A close the object
 * makes is answered by its client once the call that made it has ended.
 *
 * Each call to `make` is a fresh object, with a database of its own.
 */
import { protocolVersion } from "@durablehooks/api/Relay";
import * as Dispatch from "@durablehooks/dispatcher/Dispatch";
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import type { DispatchMessage } from "@durablehooks/delivery/application/DispatchQueue";
import type { IncomingRequest } from "@durablehooks/delivery/application/Requests";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as ListenerId from "@durablehooks/delivery/domain/ListenerId";
import * as HttpSender from "@durablehooks/http/HttpSender";
import { SourceName } from "@durablehooks/routing/domain/Names";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import * as BunDatabase from "@durablehooks/sqlite/BunDatabase";
import { Database } from "@durablehooks/sqlite/Database";
import { Anyone, type Principal } from "@durablehooks/tenancy/domain/Principal";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Schema,
  Semaphore,
} from "effect";
import {
  HttpClient,
  HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import * as EnvironmentClient from "../../src/EnvironmentClient.ts";
import * as EnvironmentCore from "../../src/EnvironmentCore.ts";
import { PrincipalHeader, principalHeader } from "../../src/PrincipalHeader.ts";
import * as Destinations from "./Destinations.ts";
import * as ObjectPorts from "./ObjectPorts.ts";
import type * as Sockets from "./Sockets.ts";
import * as Wire from "./Wire.ts";

export interface Options {
  readonly botSource?: string;
  readonly directoryAccess?: EnvironmentCore.Options["directoryAccess"];
  /** The deployment's retry waits; the schedule's own when left out. */
  readonly retryWaits?: ReadonlyArray<Duration.Input>;
  /** The deployment's flush interval; usage's own when left out. */
  readonly flushInterval?: Duration.Input;
  /** How many days history is kept; for ever when left out. */
  readonly retentionDays?: number;
  /**
   * Why the dispatcher would not send to a URL, as a deployed stage says
   * of one that is not public. Every URL is sent to when left out, as on a
   * local stack.
   */
  readonly refuse?: (url: string) => Option.Option<string>;
  /** When the test starts, if the clock has not been set later already. */
  readonly start?: DateTime.Utc;
}

/** A webhook as ingest hands it to the object. */
export interface Webhook {
  readonly method?: IncomingRequest["method"];
  readonly query?: string;
  /**
   * Lowercased, as ingest passes them. A sender's that set none sends
   * `content-type: application/json` and `stripe-signature: t=1,v1=abc`,
   * as the integration tests' sender does.
   */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

/** A moment late enough that a signature's time is a real one. */
const defaultStart = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

/** The most the clock is stepped, or a delivery waited for, before a test fails. */
const maxSteps = 10_000;
/** A message the dispatcher hands back is sent again this many times, as the queue's `maxRetries`. */
const maxRetries = 10;

const developmentKeys = () => {
  const key = Option.getOrThrow(
    SecretsKeyValue.decode(SecretsKeyValue.developmentKey(1)),
  );
  return {
    sealing: 1,
    reads: new Map([[1, Effect.succeed(Redacted.make(key))]]),
  };
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const encodePrincipal = Schema.encodeSync(PrincipalHeader);

/** A response's body, as text. */
const textOf = (response: HttpServerResponse.HttpServerResponse) =>
  response.body._tag === "Uint8Array" ? decoder.decode(response.body.body) : "";

/** What the object answered an upgrade, and the socket it accepted. */
export interface Upgraded {
  readonly status: number;
  /** The body of a refusal; empty for a 101. */
  readonly body: string;
  /** The socket's client, for a 101. */
  readonly client: Sockets.Client | null;
}

/**
 * The client's calls with nothing required of Alchemy's runtime. The
 * object's calls are typed as running in a Worker (`RuntimeContext`), and
 * here the stub reads none of it, so only the type changes.
 */
type Unbound<C> = {
  readonly [K in keyof C]: C[K] extends (
    ...args: infer A
  ) => Effect.Effect<infer X, infer E, unknown>
    ? (...args: A) => Effect.Effect<X, E>
    : C[K];
};
const unbound = <C>(client: C) => client as unknown as Unbound<C>;

export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const scope = yield* Effect.scope;
  const start = DateTime.toEpochMillis(options.start ?? defaultStart);
  if ((yield* Clock.currentTimeMillis) < start) {
    yield* TestClock.setTime(start);
  }

  const environmentId = yield* EnvironmentId.generate.pipe(
    Effect.provide(CryptoAtOnce),
  );
  const ports = ObjectPorts.make();
  const destinations = Destinations.make();
  const gate = yield* Semaphore.make(1);

  const core = yield* EnvironmentCore.make({
    objectId: `harness-${environmentId}`,
    directoryAccess: options.directoryAccess,
    ...(options.botSource
      ? {
          botSource: {
            environment: environmentId,
            source: SourceName.make(options.botSource),
          },
        }
      : {}),
    retryWaits: Option.fromNullishOr(options.retryWaits).pipe(
      Option.map((waits) => waits.map(Duration.fromInputUnsafe)),
    ),
    flushInterval: Option.fromNullishOr(options.flushInterval).pipe(
      Option.map(Duration.fromInputUnsafe),
    ),
    retentionDays: Option.fromNullishOr(options.retentionDays),
    secretsKeys: developmentKeys(),
    crypto: CryptoAtOnce,
    openDatabase: Effect.map(
      Layer.build(BunDatabase.layer({ filename: ":memory:" })),
      (built) => Context.get(built, Database),
    ).pipe(
      Effect.tap((db) => Effect.sync(() => ports.holdDatabase(db))),
      Effect.orDie,
    ),
  }).pipe(Effect.provideContext(ports.context));

  const handlers = core as unknown as Wire.Handlers & {
    readonly fetch: Effect.Effect<
      unknown,
      unknown,
      HttpServerRequest.HttpServerRequest
    >;
  };
  // Each call, `fetch` too, ends with the clients' answers to any close it
  // made, as those arrive once it has returned.
  const sockets = ports.sockets;
  const stub = new Proxy(
    Wire.stub(
      gate,
      handlers,
      (request) => (effect) =>
        Effect.provideService(
          effect,
          HttpServerRequest.HttpServerRequest,
          request,
        ),
    ),
    {
      get: (target, method) => {
        const call: unknown = Reflect.get(target, method);
        return typeof call === "function"
          ? (...args: ReadonlyArray<unknown>) =>
              Effect.ensuring(
                call(...args) as Effect.Effect<unknown, unknown>,
                sockets.answer,
              )
          : call;
      },
    },
  ) as EnvironmentClient.EnvironmentStub;
  // The runtime's handlers, which a client's frames and closes reach, one
  // call at a time like the rest. A handler that fails is the test's to see.
  sockets.bind({
    message: (socket, message) =>
      Effect.orDie(gate.withPermits(1)(core.webSocketMessage(socket, message))),
    close: (socket, code, reason, wasClean) =>
      Effect.orDie(
        gate.withPermits(1)(
          core.webSocketClose(socket, code, reason, wasClean),
        ),
      ),
  });
  const namespace: EnvironmentClient.EnvironmentNamespace<EnvironmentClient.EnvironmentStub> =
    {
      jurisdiction: () => ({
        getByName: (name) => {
          if (name !== environmentId) {
            throw new Error(`This harness holds ${environmentId}, not ${name}`);
          }
          return stub;
        },
      }),
    };
  const client = unbound(EnvironmentClient.make(namespace, environmentId));

  // The dispatcher, as its Worker makes it, sending to the destinations.
  const dispatch = Dispatch.make({
    environment: (id) => unbound(EnvironmentClient.make(namespace, id)),
    send: (job) =>
      HttpSender.send(job).pipe(
        Effect.provideService(HttpClient.HttpClient, destinations.client),
      ),
    refuse: options.refuse ?? (() => Option.none()),
  });

  /** A message being handled, and what it waits on, if anything. */
  interface InFlight {
    readonly fiber: Fiber.Fiber<void>;
    /** While parked: whether what it waits on has let it go. */
    released: (() => boolean) | null;
  }
  let inFlight: Array<InFlight> = [];
  const retried = new Map<string, number>();
  const dropped: Array<DispatchMessage> = [];

  const handOver = (message: DispatchMessage) =>
    Effect.gen(function* () {
      let settled: "ack" | "retry" | undefined;
      const entry: InFlight = {
        fiber: undefined as unknown as Fiber.Fiber<void>,
        released: null,
      };
      const parking = Destinations.Parking.of({
        park: (wait, released) =>
          Effect.suspend(() => {
            entry.released = released;
            return wait;
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                entry.released = null;
              }),
            ),
          ),
      });
      const key = `${message.environmentId}/${message.deliveryId}`;
      const fiber = yield* dispatch({
        body: message,
        ack: () => {
          settled = "ack";
        },
        retry: () => {
          settled = "retry";
        },
      }).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (settled !== "retry") return;
            const times = (retried.get(key) ?? 0) + 1;
            retried.set(key, times);
            if (times > maxRetries) dropped.push(message);
            else ports.requeue(message);
          }),
        ),
        Effect.provideService(Destinations.Parking, parking),
        Effect.forkIn(scope),
      );
      (entry as { fiber: Fiber.Fiber<void> }).fiber = fiber;
      inFlight.push(entry);
    });

  /** Lets one message run until it ends or waits on a destination. */
  const runOn = (entry: InFlight) =>
    Effect.gen(function* () {
      for (let turn = 0; turn < 100_000; turn++) {
        if (entry.fiber.pollUnsafe() !== undefined) return;
        if (entry.released !== null && !entry.released()) return;
        yield* Effect.yieldNow;
      }
      return yield* Effect.die(
        new Error("a dispatch neither ended nor waited on a destination"),
      );
    });

  /**
   * Sends everything queued, and whatever sending it queues, until nothing
   * is left but sends waiting on a destination.
   */
  const drain = Effect.gen(function* () {
    for (let round = 0; round < maxSteps; round++) {
      for (const message of ports.takeQueued()) {
        yield* handOver(message);
      }
      for (const entry of inFlight) {
        yield* runOn(entry);
      }
      inFlight = inFlight.filter((entry) => {
        const exit = entry.fiber.pollUnsafe();
        if (exit !== undefined && exit._tag === "Failure") {
          throw new Error("a dispatch broke", { cause: exit.cause });
        }
        return exit === undefined;
      });
      if (!ports.hasQueued()) return;
    }
    return yield* Effect.die(new Error("the queue never emptied"));
  });

  /** Runs the object's alarm, spent first, as the runtime runs it. */
  const fire = gate
    .withPermits(1)(
      Effect.suspend(() => {
        ports.spendAlarm();
        return core.alarm();
      }),
    )
    .pipe(
      Effect.catchCause((cause) =>
        Effect.die(new Error("the object's alarm failed", { cause })),
      ),
    );

  /**
   * Moves the clock to `target`, firing the alarm each time it is reached
   * and sending what that queued.
   */
  const runUntil = (target: number) =>
    Effect.gen(function* () {
      for (let step = 0; step < maxSteps; step++) {
        yield* drain;
        const now = yield* Clock.currentTimeMillis;
        const at = ports.alarm();
        if (at !== null && at <= now) {
          yield* fire;
          continue;
        }
        const next = at === null ? target : Math.min(at, target);
        if (next > now) {
          yield* TestClock.setTime(next);
          continue;
        }
        return;
      }
      return yield* Effect.die(
        new Error("the object's alarm kept firing without the clock moving"),
      );
    });

  /** Moves the clock on by `duration`, with everything that happens meanwhile. */
  const advance = (duration: Duration.Input) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      runUntil(now + Duration.toMillis(Duration.fromInputUnsafe(duration))),
    );

  /**
   * The delivery once it is no longer pending: the clock moved from alarm to
   * alarm, each firing as it would, until it has settled.
   */
  const settled = (deliveryId: DeliveryId) =>
    Effect.gen(function* () {
      for (let step = 0; step < maxSteps; step++) {
        yield* drain;
        const detail: DeliveryDetail = yield* Effect.orDie(
          client.getDelivery(deliveryId),
        );
        if (detail.delivery.status !== "pending") return detail;
        const at = ports.alarm();
        if (at === null) {
          return yield* Effect.die(
            new Error(
              `delivery ${deliveryId} is pending, and the object has no alarm to move it on`,
            ),
          );
        }
        yield* runUntil(Math.max(at, yield* Clock.currentTimeMillis));
      }
      return yield* Effect.die(
        new Error(`delivery ${deliveryId} is still pending`),
      );
    });

  /** A webhook in, as ingest calls the object with it. Sends nothing yet. */
  const receive = (path: string, webhook: Webhook = {}) => {
    const body =
      typeof webhook.body === "string"
        ? encoder.encode(webhook.body)
        : (webhook.body ?? encoder.encode("{}"));
    return client.receive({
      environmentId,
      method: webhook.method ?? "POST",
      path,
      query: webhook.query ?? "",
      headers: webhook.headers ?? {
        "content-type": "application/json",
        "stripe-signature": "t=1,v1=abc",
      },
      body,
    });
  };

  /**
   * An upgrade of the relay's address, as the API Worker passes it on: the
   * principal it let in in `principalHeader` (`Anyone` unless said; `null`
   * for none), and `upgrade: websocket` unless said otherwise.
   */
  const connect = (
    query: Readonly<Record<string, string>>,
    options: {
      readonly principal?: Principal | null;
      readonly upgrade?: boolean;
    } = {},
  ) =>
    Effect.gen(function* () {
      const principal =
        options.principal === undefined ? new Anyone({}) : options.principal;
      const headers: Record<string, string> = {};
      if (options.upgrade !== false) headers["upgrade"] = "websocket";
      if (principal !== null) {
        headers[principalHeader] = encodePrincipal(principal);
      }
      const request = HttpServerRequest.fromWeb(
        new Request(
          `http://environment/v1/environments/${environmentId}/relay?${new URLSearchParams({ ...query })}`,
          { headers },
        ),
      );
      const before = sockets.count();
      const response = yield* Effect.orDie(stub.fetch(request));
      const upgraded: Upgraded = {
        status: response.status,
        body: textOf(response),
        client:
          response.status === 101 && sockets.count() > before
            ? sockets.clientAt(before)
            : null,
      };
      return upgraded;
    });

  /** The client of a socket the object accepted, or a defect. */
  const accepted = (upgraded: Upgraded) =>
    upgraded.client === null
      ? Effect.die(
          new Error(
            `the upgrade was answered ${upgraded.status}: ${upgraded.body}`,
          ),
        )
      : Effect.succeed(upgraded.client);

  /** A new `dh listen` process's identifier. */
  const newListener = ListenerId.generate.pipe(Effect.provide(CryptoAtOnce));

  return {
    environmentId,
    /** The object, through the client every Worker calls it with. */
    client,
    /** Model a purge interleaving while a socket handler awaits a remote read. */
    purgeDuringLookup: () => Effect.asVoid(core.purge()),
    /**
     * The object's stub, under the client: each call answers what crosses
     * the boundary, encoded, as the calling Worker receives it.
     */
    object: unbound(stub),
    destinations,
    receive,
    drain,
    advance,
    settled,
    /** The time the object's alarm is set for, or `null`. */
    alarm: () => ports.alarm(),
    /** What the object handed off: dispatch messages, usage, alerts, notices. */
    sent: () => ports.sent(),
    /** Messages the dispatcher handed back more times than the queue retries. */
    dropped: (): ReadonlyArray<DispatchMessage> => [...dropped],
    /** The relay's sockets, opened as the API Worker opens them. */
    relay: {
      connect,
      newListener,
      /**
       * A `dh listen` connecting, as `listener` (a new one unless given) on
       * `machine`. Its `Welcome` is left for the test to read.
       */
      listen: (
        options: {
          readonly listener?: ListenerId.ListenerId;
          readonly machine?: string;
          readonly protocol?: string;
        } = {},
      ) =>
        Effect.gen(function* () {
          const listener = options.listener ?? (yield* newListener);
          return yield* accepted(
            yield* connect({
              protocol: options.protocol ?? protocolVersion,
              listener,
              machine: options.machine ?? "desk",
            }),
          );
        }),
      /**
       * A watcher connecting from `now` or after a sequence. Its `Watching`
       * is left for the test to read.
       */
      watch: (events: string | number = "now") =>
        Effect.flatMap(
          connect({ protocol: protocolVersion, events: String(events) }),
          accepted,
        ),
    },
  };
});

export type ObjectHarness = Effect.Success<ReturnType<typeof make>>;
