/**
 * The relay's socket against the stack booted in this process, sign-in off:
 * what only the real runtime and the Workers in front of the object show
 * (docs/relay.md). The upgrade through the API Worker to an environment's
 * object, the welcome and presence; the runtime's own answer to `ping`;
 * the API Worker's refusals; a body of 5 MiB in one frame, workerd's limit;
 * the close codes workerd reports for a close with no code (1005) and a cut
 * (1006); an upgrade, a listener's and a watcher's, through the web Worker;
 * a webhook's rows reaching a watcher through ingest and the real
 * dispatcher; and what is left after the object has been evicted with
 * sockets open.
 *
 * The rules the object applies on its sockets (one listener, takeover and
 * replacement, `Take` and `Outcome`, a frame that is not one, watchers'
 * replay, bound and limit, `ListenerChanged`, the object's own refusals)
 * are tested on the object in Bun, its sockets as workerd's hibernation
 * API keeps them (`apps/environment/test/Listening.test.ts`,
 * `Taking.test.ts`, `Watching.test.ts`, on `support/Sockets.ts`).
 *
 * Each test uses an environment of its own, so its object is its own. The
 * object's runtime handlers are not checked by the types, so each one is
 * reached here through the real runtime: `fetch` (every upgrade),
 * `webSocketMessage` (a `ping` the auto-response does not match, `Take`,
 * `Outcome`) and `webSocketClose` (one with no code, a cut). `alarm` is
 * reached by every retry (`deliver.test.ts`) and every usage report
 * (`usage-object.test.ts`, and `receive.test.ts`, whose stored request
 * asks for retention's wake-up); that the sweep it runs nudges a machine again
 * for a delivery that fell due is `adapters/sqlite/test/Deliveries.test.ts`'s,
 * on a clock it moves. A socket reaching its hour is a rule tested in a
 * table (`apps/environment/test/Watcher.test.ts`); no test waits an hour.
 *
 * An eviction is waited for, since only time causes one, and then seen in
 * the object's log: a second instance started. One test waits, once, for
 * all of it: a listener's socket, a claimed delivery's `Outcome`, a
 * watcher's socket, and a deleted environment's object (purged through
 * `ObjectProbe`, as an operator's delete purges it), which builds no
 * tables again when it wakes.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import {
  type Change,
  type Down,
  eventOf,
  type Job,
  Outcome,
  ping,
  pong,
  Take,
  UpFrame,
  type WatchDown,
  type Watching,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Test from "@alchemy.run/test/Bun";
import { Duration, Effect, Option, Schedule, Schema } from "effect";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it (the `open` lane, `Lanes.ts`):
// anyone may listen anywhere.

// With `ObjectProbe`, the lane's, which purges an object as an operator's
// delete does.
const { test, stack } = Stack.make();
const { random, timeout } = Stack;

/** An environment of its own, the API, and a way to open relay sockets. */
const setUp = Effect.gen(function* () {
  const { apiUrl, objectLog } = yield* stack;
  const environmentId = yield* Stack.newEnvironment;
  yield* Test.getWhenReady(
    `${apiUrl}/v1/environments/${environmentId}/presence`,
  );
  const api = yield* Stack.client(apiUrl);
  const address = `/v1/environments/${environmentId}/relay`;
  const base = `${apiUrl.replace(/^http/, "ws")}${address}`;
  const presence = api.relay
    .presence({ params: { environmentId } })
    .pipe(Effect.map((found) => found.listening));
  const connect = (listener: string, machine: string) =>
    RelaySocket.open(`${base}?${RelaySocket.query(listener, machine)}`);
  /** A watcher's socket, from `now` or after a sequence. */
  const watch = (events: string | number = "now") =>
    RelaySocket.open(`${base}?${RelaySocket.watchQuery(events)}`);
  /** How many instances of this environment's object have started. */
  const starts = Stack.startsOf(objectLog, environmentId);
  return { environmentId, address, presence, connect, watch, starts };
});

/** The first frame on a watcher's socket, which must be `Watching`. */
const welcomed = (socket: RelaySocket.RelaySocket) =>
  Effect.gen(function* () {
    const first: WatchDown = yield* socket.nextWatch;
    expect(first._tag).toBe("Watching");
    return first as Watching;
  });

/** The next `count` frames on a watcher's socket, each a `Change`. */
const changes = (socket: RelaySocket.RelaySocket, count: number) =>
  Effect.gen(function* () {
    const found: Array<Change> = [];
    while (found.length < count) {
      const frame: WatchDown = yield* socket.nextWatch;
      expect(frame._tag).toBe("Change");
      found.push(frame as Change);
    }
    return found;
  });

/** `Change` frames up to and including the first of `kind`. */
const changesUntil = (socket: RelaySocket.RelaySocket, kind: string) =>
  Effect.gen(function* () {
    const found: Array<Change> = [];
    for (;;) {
      const frame: WatchDown = yield* socket.nextWatch;
      expect(frame._tag).toBe("Change");
      found.push(frame as Change);
      if ((frame as Change).kind === kind) return found;
    }
  });

const kinds = (found: ReadonlyArray<Change>) =>
  found.map((change) => change.kind);
const sequences = (found: ReadonlyArray<Change>) =>
  found.map((change) => change.sequence);

/**
 * Waits out an idle object's eviction: the local runtime evicts one after
 * 10 seconds with a socket open (measured when the relay was designed: not
 * at 9, at 10). Nothing may be sent meanwhile, or nothing is evicted; the
 * test then checks a new instance started. Nothing but time evicts an
 * object, so this is the one wait on the clock in the layer: one test
 * sets up everything that must survive an eviction, on objects of its own,
 * and waits once (the allow list of `tests/no-waiting` in `bunfig.toml`,
 * and the exceptions of `Budget.ts`, name it).
 */
const evictionWait = Duration.seconds(12);

/** The dispatcher's destination, for a source routed to both kinds. */
let destination: ReturnType<typeof Bun.serve>;
beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: () => new Response("thanks"),
  });
});
afterAllBun(() => destination.stop(true));

const encodeUp = Schema.encodeSync(UpFrame);

/** Where the machine's app is, as routing names it. Nothing listens there. */
const machineApp = "http://localhost:3000/webhooks/stripe";

const ok = new Responded({
  status: 200,
  contentType: "text/plain",
  bodyExcerpt: new TextEncoder().encode("ok"),
});

/**
 * An environment of its own whose source `stripe` goes `via: "listen"` to
 * the machine's app, and, if asked, to the dispatcher's destination too.
 */
const setUpRouted = (options: { readonly alsoDispatched?: boolean } = {}) =>
  Effect.gen(function* () {
    const base = yield* setUp;
    const { apiUrl, ingestUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    const { environmentId } = base;
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: machineApp, via: "listen" },
          ...(options.alsoDispatched
            ? { audit: { url: `http://localhost:${destination.port}/audit` } }
            : {}),
        },
        connections: [
          { source: "stripe", destination: "app" },
          ...(options.alsoDispatched
            ? [{ source: "stripe", destination: "audit" }]
            : []),
        ],
      }),
    });
    const post = (body: Uint8Array, path = "/stripe") =>
      Stack.post(ingestUrl, environmentId, path, { body });
    const detail = (deliveryId: DeliveryId) =>
      api.deliveries.get({ params: { environmentId, deliveryId } });
    /** A listener's socket, welcomed. */
    const listen = Effect.gen(function* () {
      const socket = yield* base.connect(
        yield* random(RelaySocket.newListener),
        "desk",
      );
      expect((yield* socket.nextFrame)._tag).toBe("Welcome");
      return socket;
    });
    return { ...base, api, post, detail, listen };
  });

/** Sends `Take` and returns the answer, which must be a `Job`. */
const takeJob = (socket: RelaySocket.RelaySocket, claims?: true) =>
  Effect.gen(function* () {
    yield* socket.send(encodeUp(new Take({ claims })));
    const answer: Down = yield* socket.nextFrame;
    expect(answer._tag).toBe("Job");
    return (answer as Job).job;
  });

test(
  "Welcome is the first frame, and presence shows the machine online, as anyone",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    expect(yield* presence).toBeNull();

    const listener = yield* random(RelaySocket.newListener);
    const socket = yield* connect(listener, "Mara's MacBook");
    const first = yield* socket.nextFrame;
    const listening = yield* presence;

    expect(first).toMatchObject({
      _tag: "Welcome",
      heartbeatSeconds: 30,
      reconnectWithinSeconds: 3600,
    });
    expect(listening).toMatchObject({
      listener,
      machine: "Mara's MacBook",
      principal: { _tag: "Anyone" },
      online: true,
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "ping gets pong, from the runtime and from the handler alike",
  Effect.gen(function* () {
    const { connect } = yield* setUp;
    const socket = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* socket.nextFrame;

    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    // As bytes the auto-response does not match it, so it reaches
    // `webSocketMessage`, which answers the same.
    yield* socket.send(new TextEncoder().encode(ping));
    expect(yield* socket.nextText).toBe(pong);
    // A frame is answered, and the socket stays.
    yield* socket.send(JSON.stringify({ _tag: "Take" }));
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a 5 MiB body comes down whole, in one frame",
  Effect.gen(function* () {
    const { post, listen } = yield* setUpRouted();
    const socket = yield* listen;
    const body = new Uint8Array(5 * 1024 * 1024);
    for (let index = 0; index < body.length; index++) {
      body[index] = (index * 31 + 7) % 256;
    }

    const received = yield* post(body);
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    const job = yield* takeJob(socket);

    expect(job.deliveryId).toBe(received.deliveries[0]!);
    expect(job.body.byteLength).toBe(body.byteLength);
    expect(job.body).toEqual(body);
    // A protocol 1 listener from before claim IDs uses the original frames.
    expect(job.claimId).toBeUndefined();
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId: job.deliveryId,
          durationMillis: 42,
          outcome: ok,
        }),
      ),
    );
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      status: "delivered",
    });
  }).pipe(Effect.scoped),
  timeout,
);

/** How a deleted environment's object says it woke. */
const wokeDeleted = "a deleted environment's object woke: it refuses";

/** A webhook to an ingest address: its status and what was answered. */
const postTo = (address: string) =>
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    return yield* Effect.promise(async () => {
      const response = await fetch(`${ingestUrl}/in/${address}/stripe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      return { status: response.status, text: await response.text() };
    });
  });

test(
  "after an object is evicted: a listener's socket is open and presence is right, an Outcome is still recorded, a watcher is sent the next row, and a deleted environment's object refuses and builds no tables again",
  Effect.gen(function* () {
    const { ingestUrl, probeUrl, objectLog } = yield* stack;

    // A listener's socket, open.
    const listening = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);
    const socket = yield* listening.connect(listener, "desk");
    yield* socket.nextFrame;

    // A delivery a machine took, and has not reported. The claim is a
    // row, not anything the evicted instance held.
    const taking = yield* setUpRouted();
    const machine = yield* taking.listen;
    const taken = yield* taking.post(new TextEncoder().encode("{}"));
    const deliveryId = taken.deliveries[0]!;
    expect((yield* machine.nextFrame)._tag).toBe("Waiting");
    const job = yield* takeJob(machine, true);
    expect(job.claimId).toBeDefined();

    // A watcher's socket, welcomed.
    const watching = yield* setUp;
    const watcher = yield* watching.watch();
    yield* welcomed(watcher);

    // A deleted environment: it stored a webhook, then was purged.
    const deleting = yield* setUp;
    const warm = yield* Stack.post(
      ingestUrl,
      deleting.environmentId,
      "/stripe",
    );
    const tablesBefore = Stack.tablesOf(deleting.environmentId);
    const purgePath = `/environments/${deleting.environmentId}/purge`;
    const purged = yield* Stack.probe(probeUrl, purgePath);
    const tablesPurged = Stack.tablesOf(deleting.environmentId);
    const woke = Effect.map(
      objectLog,
      (log) => log.split(wokeDeleted).length - 1,
    );

    const before = {
      listening: yield* listening.starts,
      taking: yield* taking.starts,
      watching: yield* watching.starts,
      woke: yield* woke,
    };
    yield* Effect.sleep(evictionWait);

    // The listener: the same socket, open, and the call that wakes a fresh
    // instance knows it from its tag and attachment alone.
    expect(socket.raw.readyState).toBe(WebSocket.OPEN);
    const present = yield* listening.presence;
    expect(yield* listening.starts).toBe(before.listening + 1);
    expect(present).toMatchObject({
      listener,
      machine: "desk",
      principal: { _tag: "Anyone" },
      online: true,
    });
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    yield* socket.send(new TextEncoder().encode(ping));
    expect(yield* socket.nextText).toBe(pong);

    // The machine's Outcome, after the eviction: recorded once.
    yield* machine.send(
      encodeUp(
        new Outcome({
          deliveryId,
          claimId: job.claimId,
          durationMillis: 42,
          outcome: ok,
        }),
      ),
    );
    expect(yield* machine.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId,
      claimId: job.claimId,
      status: "delivered",
    });
    expect(yield* taking.starts).toBe(before.taking + 1);
    expect((yield* taking.detail(deliveryId)).attempts).toHaveLength(1);

    // The watcher: open, and the webhook that wakes a fresh instance,
    // which finds it by its tag and where it is by its attachment, is
    // sent to it.
    expect(watcher.raw.readyState).toBe(WebSocket.OPEN);
    const received = yield* Stack.post(
      ingestUrl,
      watching.environmentId,
      "/stripe",
    );
    const [change] = yield* changes(watcher, 1);
    expect(yield* watching.starts).toBe(before.watching + 1);
    expect(change).toMatchObject({
      sequence: 1,
      kind: "RequestReceived",
      subjectId: received.id,
    });

    // The deleted environment: purging again wakes a fresh instance from
    // the marker alone, which answers the same last usage, refuses a
    // webhook as an address that names nothing, and opens no database, so
    // its migrations build no tables again.
    const again = yield* Stack.probe(probeUrl, purgePath);
    const afterWaking = Stack.tablesOf(deleting.environmentId);
    const woken = yield* postTo(deleting.environmentId);
    const unknown = yield* postTo("nosuchslug00");
    expect(yield* woke).toBe(before.woke + 1);
    expect(warm.deliveries).toEqual([]);
    for (const table of ["requests", "deliveries", "pause"]) {
      expect(tablesBefore).toContain(table);
    }
    expect(purged.status).toBe(200);
    expect(tablesPurged).not.toContain("requests");
    expect(again).toEqual(purged);
    expect(woken.status).toBe(404);
    expect(woken.text).toBe(unknown.text);
    expect(afterWaking).not.toContain("requests");
    expect(afterWaking).not.toContain("deliveries");
    expect(afterWaking.some((name) => name.includes("migrations"))).toBe(false);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the API refuses, in its own shape, an address that names no environment and a request that is not an upgrade",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { address } = yield* setUp;
    const get = (path: string) =>
      Effect.promise(async () => {
        const response = await fetch(`${apiUrl}${path}`);
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      });

    expect(yield* get("/v1/environments/nope/relay")).toEqual({
      status: 400,
      body: { _tag: "BadRequest", message: "Invalid environment ID." },
    });
    expect(yield* get(address)).toEqual({
      status: 426,
      body: {
        _tag: "UpgradeRequired",
        message: "WebSocket required. Connect with `dh listen`.",
      },
    });
  }),
  timeout,
);

test(
  "a close with no code is answered with 1000, and after a cut nobody is listening",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const quiet = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* quiet.nextFrame;
    // The object is told 1005, which may not be sent back.
    expect((yield* quiet.close(null)).code).toBe(1000);

    const cut = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* cut.nextFrame;
    // No close frame: the object is told 1006.
    yield* cut.cut;
    const nobody = yield* presence.pipe(
      Effect.repeat({
        until: (listening) => listening === null,
        schedule: Schedule.spaced(Duration.millis(20)),
        times: 250,
      }),
    );
    expect(nobody).toBeNull();

    // The object is none the worse: the next machine is welcomed.
    const next = yield* connect(yield* random(RelaySocket.newListener), "m");
    expect((yield* next.nextFrame)._tag).toBe("Welcome");
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "an upgrade through the web origin is passed on to the API Worker whole",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const { address, presence } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);

    const socket = yield* RelaySocket.open(
      `${webUrl.replace(/^http/, "ws")}${address}?${RelaySocket.query(listener, "desk")}`,
    );

    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    expect(yield* presence).toMatchObject({ listener, online: true });
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a webhook's rows reach a watcher as they are written, in order: received, deliveries created, the dispatcher's attempt",
  Effect.gen(function* () {
    const { post, watch } = yield* setUpRouted({ alsoDispatched: true });
    const socket = yield* watch();
    // The routing applied is row 1.
    expect((yield* welcomed(socket)).after).toBe(1);

    const received = yield* post(new TextEncoder().encode("{}"));
    const [forMachine, forDispatcher] = received.deliveries;
    if (forMachine === undefined || forDispatcher === undefined) {
      throw new Error("two deliveries were expected");
    }
    const found = yield* changesUntil(socket, "AttemptRecorded");

    // The dispatcher's hand-out made the destination's signing secret.
    expect(kinds(found)).toEqual([
      "RequestReceived",
      "DeliveryCreated",
      "DeliveryCreated",
      "SecretSet",
      "AttemptRecorded",
    ]);
    expect(sequences(found)).toEqual([2, 3, 4, 5, 6]);
    expect(found.map((change) => change.subjectId)).toEqual([
      received.id,
      forMachine,
      forDispatcher,
      "destination/audit",
      forDispatcher,
    ]);
    // Every one reads as an event this build knows.
    for (const change of found) {
      expect(Option.isSome(eventOf(change))).toBe(true);
    }
    // It says the attempt whole and where it went, so `dh tail` prints it
    // from the row, whatever the delivery has done by the time it reads.
    expect(Option.getOrThrow(eventOf(found[4]!))).toMatchObject({
      _tag: "AttemptRecorded",
      deliveryId: forDispatcher,
      requestId: received.id,
      number: 1,
      deliveryStatus: "delivered",
      destination: "audit",
      url: expect.stringMatching(/\/audit$/),
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a watcher connects through the web origin as through the API",
  Effect.gen(function* () {
    const { webUrl, ingestUrl } = yield* stack;
    const { environmentId, address } = yield* setUp;

    const socket = yield* RelaySocket.open(
      `${webUrl.replace(/^http/, "ws")}${address}?${RelaySocket.watchQuery("now")}`,
    );
    expect(yield* welcomed(socket)).toMatchObject({ after: 0 });
    yield* Stack.post(ingestUrl, environmentId, "/stripe");

    expect((yield* changes(socket, 1))[0]!.kind).toBe("RequestReceived");
  }).pipe(Effect.scoped),
  timeout,
);
