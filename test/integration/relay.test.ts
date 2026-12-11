/**
 * The relay's socket against the stack booted in this process, sign-in off:
 * the upgrade through the API Worker to an environment's object, the
 * welcome, presence, the one-listener rule, the heartbeat, what is left
 * after the object has been evicted with the socket open, and deliveries
 * over it, a machine's half played by the test (docs/relay.md).
 *
 * Each test uses an environment of its own, so its object is its own. The
 * object's runtime handlers are not checked by the types, so each one is
 * reached here: `fetch` (every upgrade, and a query that is not the
 * relay's), `webSocketMessage` (a `ping` the auto-response does not match,
 * `Take`, `Outcome`, a frame that is not one) and `webSocketClose` (a
 * clean close, one with no code, a cut). `alarm` is reached by every retry
 * (`deliver.test.ts`) and every usage report (`usage-object.test.ts`); that
 * the sweep it runs nudges a machine again for a delivery that fell due is
 * `adapters/sqlite/test/Deliveries.test.ts`'s, on a clock it moves.
 * A delivery for the machine replayed through the API is offered to it
 * again over the same socket.
 *
 * Watchers too: the first frame, the change log's rows as they are written
 * (by ingest, the dispatcher's attempt, routing, and a listener's `Outcome`
 * over its own socket), what was missed replayed from a sequence, the
 * answer past the replay bound, the limit on watchers, a frame from one
 * (1007), closed and cut ones that do not stop the rest, the eviction, a
 * listener beside a watcher, and a watcher through the web Worker. And
 * `ListenerChanged`, sent to every watcher when a listener's socket is let
 * in (new, replacing its own, taking over) and when one closes, from
 * `fetch` and `webSocketClose`; never for a watcher's own close. A
 * socket reaching its hour is a rule tested in a table
 * (`apps/environment/test/Watcher.test.ts`); no test waits an hour.
 * The object's own refusals of a request with no principal header, or one
 * that is not an upgrade, cannot be reached: only the API Worker calls its
 * `fetch`, and it checks both first.
 *
 * A machine's attempt on the request's timeline (docs/timeline.md): one
 * reported with its response's headers keeps them, as far as the rule
 * keeps them whatever the machine sent, and what `Take` handed out; one
 * from a `dh listen` from before them is recorded without.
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
  CloseCode,
  type Down,
  eventOf,
  type Job,
  Outcome,
  ping,
  pong,
  replayLimit,
  Take,
  UpFrame,
  watcherLimit,
  type WatchDown,
  type Watching,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { createHmac } from "node:crypto";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DestinationName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Test from "@alchemy.run/test/Bun";
import {
  DateTime,
  Duration,
  Effect,
  Option,
  Redacted,
  Schedule,
  Schema,
} from "effect";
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
  const connect = (listener: string, machine: string, protocol?: string) =>
    RelaySocket.open(
      `${base}?${RelaySocket.query(listener, machine, protocol)}`,
    );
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
/** `from` up to `to`, both included. */
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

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

/**
 * The dispatcher's destination, for a source routed to both kinds. At
 * `/held` it answers only once `heldUntil` settles, so a test can watch
 * what happens while an attempt is under way.
 */
let destination: ReturnType<typeof Bun.serve>;
const dispatched: Array<string> = [];
let heldUntil: Promise<void> = Promise.resolve();
beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: async (request) => {
      dispatched.push(request.headers.get("x-durablehooks-delivery-id") ?? "");
      if (new URL(request.url).pathname === "/held") {
        await heldUntil;
      }
      return new Response("thanks");
    },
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
const setUpRouted = (
  options: {
    readonly alsoDispatched?: boolean;
    /** Where on the dispatcher's destination it goes: `/audit`. */
    readonly dispatchedPath?: string;
  } = {},
) =>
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
            ? {
                audit: {
                  url: `http://localhost:${destination.port}${options.dispatchedPath ?? "/audit"}`,
                },
              }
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
    const settled = (deliveryId: DeliveryId) =>
      Stack.settled(api, environmentId, deliveryId);
    /** A listener's socket, welcomed. */
    const listen = Effect.gen(function* () {
      const socket = yield* base.connect(
        yield* random(RelaySocket.newListener),
        "desk",
      );
      expect((yield* socket.nextFrame)._tag).toBe("Welcome");
      return socket;
    });
    return { ...base, api, post, detail, settled, listen };
  });

/** Sends `Take` and returns the answer, which must be a `Job`. */
const takeJob = (socket: RelaySocket.RelaySocket) =>
  Effect.gen(function* () {
    yield* socket.send(encodeUp(new Take({})));
    const answer: Down = yield* socket.nextFrame;
    expect(answer._tag).toBe("Job");
    return (answer as Job).job;
  });

const outcomeFor = (deliveryId: DeliveryId, durationMillis = 42) =>
  encodeUp(new Outcome({ deliveryId, durationMillis, outcome: ok }));

/** A destination's signing secret, as the API reveals it. */
const revealedSecret = (environmentId: EnvironmentId, destination: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    const shown = yield* api.secrets.revealDestination({
      params: {
        environmentId,
        destination: DestinationName.make(destination),
      },
    });
    return Redacted.value(shown.secret);
  });

/** Ours, as a Standard Webhooks library computes it. */
const standardSignature = (
  secret: string,
  id: string,
  timestamp: string,
  body: Uint8Array,
) =>
  `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${timestamp}.`)
    .update(body)
    .digest("base64")}`;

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
  "a second listener takes over: the first is told who, closed with 4001",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const [one, two] = yield* random(
      Effect.all([RelaySocket.newListener, RelaySocket.newListener]),
    );
    const desk = yield* connect(one, "desk");
    yield* desk.nextFrame;
    const laptop = yield* connect(two, "laptop");
    expect((yield* laptop.nextFrame)._tag).toBe("Welcome");

    expect(yield* desk.nextFrame).toMatchObject({
      _tag: "Superseded",
      machine: "laptop",
    });
    expect((yield* desk.closed).code).toBe(CloseCode.superseded);
    expect(yield* presence).toMatchObject({
      listener: two,
      machine: "laptop",
      online: true,
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the same listener connecting again replaces its old socket with 4004, quietly",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);
    const old = yield* connect(listener, "desk");
    yield* old.nextFrame;
    const again = yield* connect(listener, "desk");
    expect((yield* again.nextFrame)._tag).toBe("Welcome");

    expect((yield* old.closed).code).toBe(CloseCode.replaced);
    expect(yield* old.pending).toEqual([]);
    expect(yield* presence).toMatchObject({ listener, online: true });
    expect(again.raw.readyState).toBe(WebSocket.OPEN);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "after a clean close, nobody is listening",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const socket = yield* connect(yield* random(RelaySocket.newListener), "m");
    yield* socket.nextFrame;
    // The object completes the closing handshake (`webSocketClose`).
    const closed = yield* socket.close(1000);
    expect(closed.code).toBe(1000);
    // The object may take a moment to see its side closed.
    const nobody = yield* presence.pipe(
      Effect.repeat({
        until: (listening) => listening === null,
        schedule: Schedule.spaced(Duration.millis(20)),
        times: 250,
      }),
    );
    expect(nobody).toBeNull();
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
  "a protocol this object does not speak is closed with 4002",
  Effect.gen(function* () {
    const { presence, connect } = yield* setUp;
    const socket = yield* connect(
      yield* random(RelaySocket.newListener),
      "m",
      "2",
    );
    expect((yield* socket.closed).code).toBe(CloseCode.unsupported);
    expect(yield* presence).toBeNull();
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a webhook for the machine: Waiting, Take gives the request to make, Outcome settles it",
  Effect.gen(function* () {
    const { environmentId, post, detail, listen } = yield* setUpRouted();
    const socket = yield* listen;
    // Not valid UTF-8, so a body that was re-encoded as text would differ.
    const body = new Uint8Array([123, 0, 255, 254, 16, 128, 125]);

    const received = yield* post(body, "/stripe/events");
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");

    const job = yield* takeJob(socket);
    expect(job.deliveryId).toBe(deliveryId);
    expect(job.requestId).toBe(received.id);
    expect(job.method).toBe("POST");
    expect(job.url).toBe(machineApp);
    expect(job.body).toEqual(body);
    expect(job.headers).toMatchObject({
      "content-type": "application/json",
      "stripe-signature": "t=1,v1=abc",
      "x-durablehooks-request-id": received.id,
      "x-durablehooks-delivery-id": deliveryId,
    });
    // Signed as the dispatcher's are: ours, for the destination's secret,
    // made as it was handed out.
    const secret = yield* revealedSecret(environmentId, "app");
    expect(job.headers["webhook-id"]).toBe(deliveryId);
    expect(job.headers["webhook-signature"]).toBe(
      standardSignature(
        secret,
        deliveryId,
        job.headers["webhook-timestamp"] ?? "",
        body,
      ),
    );
    expect(
      Math.abs(
        Number(job.headers["webhook-timestamp"]) -
          Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000),
      ),
    ).toBeLessThanOrEqual(5);
    expect(job.headers["x-durablehooks-verified"]).toBeUndefined();
    expect((yield* detail(deliveryId)).delivery.claimedUntil).not.toBeNull();

    const before = yield* DateTime.now;
    yield* socket.send(outcomeFor(deliveryId, 1500));
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId,
      status: "delivered",
    });
    const after = yield* DateTime.now;
    const settled = yield* detail(deliveryId);

    expect(settled.delivery.status).toBe("delivered");
    expect(settled.delivery.responseStatus).toBe(200);
    expect(settled.attempts).toHaveLength(1);
    expect(settled.attempts[0]?.durationMillis).toBe(1500);
    expect(settled.attempts[0]?.outcome).toEqual(ok);
    // The environment's clock: when the outcome arrived, less its duration.
    const startedAt = DateTime.toEpochMillis(settled.attempts[0]!.startedAt);
    expect(startedAt).toBeGreaterThanOrEqual(
      DateTime.toEpochMillis(before) - 1500 - 1000,
    );
    expect(startedAt).toBeLessThanOrEqual(
      DateTime.toEpochMillis(after) - 1500 + 1000,
    );
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "Take with nothing waiting gives Nothing",
  Effect.gen(function* () {
    const { listen } = yield* setUpRouted();
    const socket = yield* listen;
    yield* socket.send(encodeUp(new Take({})));
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a backlog made while nobody listened comes down oldest first",
  Effect.gen(function* () {
    const { post, listen } = yield* setUpRouted();
    const posted: Array<DeliveryId> = [];
    for (const n of [1, 2, 3]) {
      const received = yield* post(new TextEncoder().encode(`{"n":${n}}`));
      posted.push(received.deliveries[0]!);
    }

    const socket = yield* listen;
    const taken = [
      yield* takeJob(socket),
      yield* takeJob(socket),
      yield* takeJob(socket),
    ];
    yield* socket.send(encodeUp(new Take({})));

    expect(taken.map((job) => job.deliveryId)).toEqual(posted);
    expect(taken.map((job) => new TextDecoder().decode(job.body))).toEqual([
      '{"n":1}',
      '{"n":2}',
      '{"n":3}',
    ]);
    // All three are held, so a fourth Take finds nothing.
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a machine's attempt keeps its response's headers (as the rule keeps them, whatever it sent) and what Take handed out; one from a dh listen before them has none",
  Effect.gen(function* () {
    const { environmentId, api, post, listen } = yield* setUpRouted();
    const socket = yield* listen;
    /** Posts a webhook, takes it and reports `outcome`; the attempt whole. */
    const attemptOf = (outcome: Responded) =>
      Effect.gen(function* () {
        const received = yield* post(new TextEncoder().encode("{}"));
        const deliveryId = received.deliveries[0]!;
        expect((yield* socket.nextFrame)._tag).toBe("Waiting");
        yield* takeJob(socket);
        yield* socket.send(
          encodeUp(new Outcome({ deliveryId, durationMillis: 42, outcome })),
        );
        expect(yield* socket.nextFrame).toMatchObject({ _tag: "Settled" });
        const timeline = yield* api.timeline.request({
          params: { environmentId, requestId: received.id },
        });
        const [lane] = timeline.lanes;
        expect(lane).toMatchObject({ via: "listen", status: "delivered" });
        const attempts = (lane?.steps ?? []).filter(
          (step) => step._tag === "Attempt",
        );
        expect(attempts).toHaveLength(1);
        const [step] = attempts;
        if (step?._tag !== "Attempt") throw new Error("no attempt");
        return yield* api.timeline.attempt({
          params: { environmentId, deliveryId, attemptId: step.attemptId },
        });
      });

    const reported = {
      headers: [
        { name: "x-request-id", value: "from-the-app" },
        { name: "set-cookie", value: null },
      ],
      cut: false,
    };
    const withHeaders = yield* attemptOf(
      new Responded({
        status: ok.status,
        contentType: ok.contentType,
        bodyExcerpt: ok.bodyExcerpt,
        headers: reported,
      }),
    );
    // Written as an older `dh listen` writes it: no headers at all.
    const before = yield* attemptOf(ok);
    // Written as no `dh listen` writes it: more headers than are kept, and
    // a cookie's value. The environment keeps them by its own rule.
    const forged = yield* attemptOf(
      new Responded({
        status: ok.status,
        contentType: ok.contentType,
        bodyExcerpt: ok.bodyExcerpt,
        headers: {
          headers: [
            { name: "Set-Cookie", value: "session=secret" },
            ...Array.from({ length: 199 }, (_, index) => ({
              name: `x-${index}`,
              value: "v",
            })),
          ],
          cut: false,
        },
      }),
    );

    expect(withHeaders.attempt.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
      headers: reported,
    });
    expect(before.attempt.outcome._tag).toBe("Responded");
    expect("headers" in before.attempt.outcome).toBe(false);
    const kept =
      forged.attempt.outcome._tag === "Responded"
        ? forged.attempt.outcome.headers
        : undefined;
    expect(kept?.headers).toHaveLength(50);
    expect(kept?.headers[0]).toEqual({ name: "set-cookie", value: null });
    expect(kept?.cut).toBe(true);
    // `Take` kept what it handed out, ours described, for both.
    for (const detail of [withHeaders, before]) {
      expect(detail.sent?.added).toContainEqual(
        expect.objectContaining({
          _tag: "Signature",
          name: "webhook-signature",
        }),
      );
    }
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "an Outcome sent again is Settled again, and recorded once; one for an unknown delivery is Forgotten",
  Effect.gen(function* () {
    const { post, detail, listen } = yield* setUpRouted();
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* takeJob(socket);

    yield* socket.send(outcomeFor(deliveryId));
    const first = yield* socket.nextFrame;
    yield* socket.send(outcomeFor(deliveryId));
    const again = yield* socket.nextFrame;
    const unknown = "dlv_01M8F0TE5CYABT9AWXMDS4RYV2" as DeliveryId;
    yield* socket.send(outcomeFor(unknown));
    const forgotten = yield* socket.nextFrame;

    expect(first).toEqual(again);
    expect(again).toMatchObject({ _tag: "Settled", status: "delivered" });
    expect((yield* detail(deliveryId)).attempts).toHaveLength(1);
    expect(forgotten).toMatchObject({
      _tag: "Forgotten",
      deliveryId: unknown,
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a destination the dispatcher sends to, on the same source, is still delivered by it",
  Effect.gen(function* () {
    const { post, settled, detail, listen } = yield* setUpRouted({
      alsoDispatched: true,
    });
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const [forMachine, forDispatcher] = received.deliveries;
    if (forMachine === undefined || forDispatcher === undefined) {
      throw new Error("two deliveries were expected");
    }

    const delivered = yield* settled(forDispatcher);
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    const job = yield* takeJob(socket);
    yield* socket.send(encodeUp(new Take({})));

    expect(delivered.delivery.status).toBe("delivered");
    expect(dispatched).toContain(forDispatcher);
    expect(dispatched).not.toContain(forMachine);
    expect(job.deliveryId).toBe(forMachine);
    // The machine is never given the dispatcher's.
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
    expect((yield* detail(forMachine)).delivery.status).toBe("pending");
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
    yield* takeJob(machine);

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
    yield* machine.send(outcomeFor(deliveryId));
    expect(yield* machine.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId,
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
  "a frame that is not one of the protocol's closes the socket with 1007, saying why",
  Effect.gen(function* () {
    const { listen } = yield* setUpRouted();
    const socket = yield* listen;
    yield* socket.send(JSON.stringify({ _tag: "Gimme" }));

    expect(yield* socket.closed).toEqual({
      code: CloseCode.unreadable,
      reason: "Not a frame of relay protocol 1. Update dh.",
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "an upgrade with a query that is not the relay's is refused with 400 by the object",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { address, presence } = yield* setUp;

    const refused = yield* RelaySocket.handshake(
      `${apiUrl}${address}?protocol=1&listener=not-one&machine=desk`,
    );

    expect(refused).toEqual({
      status: 400,
      body: "The relay's query is not valid.",
    });
    expect(yield* presence).toBeNull();
  }),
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
  "a machine's failed attempt opens an issue for its destination, and its next success resolves it",
  Effect.gen(function* () {
    const { api, environmentId, post, listen } = yield* setUpRouted();
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* takeJob(socket);
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId,
          durationMillis: 7,
          outcome: new Responded({
            status: 502,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      status: "failed",
    });

    const [issue] = (yield* api.issues.list({
      params: { environmentId },
      query: { state: "open" },
    })).items;
    expect(issue).toMatchObject({
      destination: "app",
      kind: "502",
      attemptsFailed: 1,
      deliveriesAffected: 1,
      last: { deliveryId, failure: { _tag: "Responded", status: 502 } },
    });

    // Replayed and delivered by the machine: the issue is resolved.
    yield* api.deliveries.replay({ params: { environmentId, deliveryId } });
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* takeJob(socket);
    yield* socket.send(outcomeFor(deliveryId));
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      status: "delivered",
    });
    const resolved = yield* api.issues.get({
      params: { environmentId, issueId: issue!.id },
    });
    expect(resolved.state).toBe("resolved");
    expect(resolved.resolved).toMatchObject({ _tag: "Delivered", deliveryId });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a delivery for the machine replayed through the API is offered to it again, as its second attempt",
  Effect.gen(function* () {
    const { api, environmentId, post, detail, listen } = yield* setUpRouted();
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* takeJob(socket);
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId,
          durationMillis: 7,
          outcome: new Responded({
            status: 500,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      status: "failed",
    });

    const replayed = yield* api.deliveries.replay({
      params: { environmentId, deliveryId },
    });
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    const job = yield* takeJob(socket);
    yield* socket.send(outcomeFor(deliveryId));
    const settled = yield* socket.nextFrame;
    const after = yield* detail(deliveryId);

    expect(replayed.status).toBe("pending");
    expect(job.deliveryId).toBe(deliveryId);
    expect(job.headers["x-durablehooks-attempt"]).toBe("2");
    expect(settled).toMatchObject({ _tag: "Settled", status: "delivered" });
    expect(after.attempts.map((attempt) => attempt.number)).toEqual([1, 2]);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a watcher is welcomed with Watching, after the newest row, and is not a listener",
  Effect.gen(function* () {
    const { presence, watch } = yield* setUp;

    const socket = yield* watch();
    const first = yield* welcomed(socket);

    expect(first).toMatchObject({
      heartbeatSeconds: 30,
      reconnectWithinSeconds: 3600,
      after: 0,
      missed: false,
    });
    expect(yield* presence).toBeNull();
    // `ping` as the runtime answers it, and as bytes, as the handler does.
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    yield* socket.send(new TextEncoder().encode(ping));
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
  "events=<sequence> replays the rows written since, then goes on live",
  Effect.gen(function* () {
    const { post, watch } = yield* setUpRouted();
    const first = yield* post(new TextEncoder().encode("{}"));

    // Away since the routing, row 1: the webhook's two rows are owed.
    const socket = yield* watch(1);
    expect(yield* welcomed(socket)).toMatchObject({ after: 1, missed: false });
    const missed = yield* changes(socket, 2);
    const second = yield* post(new TextEncoder().encode("{}"));
    const live = yield* changes(socket, 2);
    // A watcher from `now` starts after all of them.
    const late = yield* watch("now");

    expect(kinds(missed)).toEqual(["RequestReceived", "DeliveryCreated"]);
    expect(sequences(missed)).toEqual([2, 3]);
    expect(missed[0]!.subjectId).toBe(first.id);
    expect(sequences(live)).toEqual([4, 5]);
    expect(live[0]!.subjectId).toBe(second.id);
    expect(yield* welcomed(late)).toMatchObject({ after: 5, missed: false });
    expect(yield* socket.pending).toEqual([]);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "past the replay bound a watcher is told it missed rows, and where the stream resumes; a live one is sent every row",
  Effect.gen(function* () {
    const { environmentId, watch } = yield* setUp;
    const { apiUrl, ingestUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    // Each webhook makes a row for itself and one for each of its five
    // deliveries, which no machine takes. Rows past the bound, written
    // well inside the 30 seconds before the sweep would add its own.
    const names = ["a", "b", "c", "d", "e"];
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: Object.fromEntries(
          names.map((name) => [name, { url: machineApp, via: "listen" }]),
        ),
        connections: names.map((name) => ({
          source: "stripe",
          destination: name,
        })),
      }),
    });
    const live = yield* watch();
    expect((yield* welcomed(live)).after).toBe(1);

    const webhooks = Math.ceil((replayLimit + 1) / 6);
    for (const _ of range(1, webhooks)) {
      yield* Stack.post(ingestUrl, environmentId, "/stripe");
    }
    const latest = 1 + webhooks * 6;
    // A live watcher is sent every one, in order.
    const all = yield* changes(live, latest - 1);
    expect(sequences(all)).toEqual(range(2, latest));

    const behind = yield* watch(0);
    const ahead = yield* watch(latest + 1000);
    const atTheBound = yield* watch(latest - replayLimit);

    expect(yield* welcomed(behind)).toMatchObject({
      after: latest,
      missed: true,
    });
    expect(yield* welcomed(ahead)).toMatchObject({
      after: latest,
      missed: true,
    });
    expect(yield* welcomed(atTheBound)).toMatchObject({
      after: latest - replayLimit,
      missed: false,
    });
    expect(sequences(yield* changes(atTheBound, replayLimit))).toEqual(
      range(latest - replayLimit + 1, latest),
    );
    // The stream resumes where `Watching` said: the next row is the next
    // one written.
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: RoutingDefinition.empty,
    });
    const [next] = yield* changes(behind, 1);
    expect(next).toMatchObject({
      sequence: latest + 1,
      kind: "RoutingApplied",
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a watcher sends nothing but ping: any frame closes it with 1007",
  Effect.gen(function* () {
    const { watch } = yield* setUp;
    const socket = yield* watch();
    yield* welcomed(socket);

    yield* socket.send(JSON.stringify({ _tag: "Take" }));

    expect(yield* socket.closed).toEqual({
      code: CloseCode.unreadable,
      reason: "A watcher sends nothing but ping in relay protocol 1.",
    });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  `an environment holds ${watcherLimit} watchers; one more is opened only to be closed with 4005`,
  Effect.gen(function* () {
    const { environmentId, watch } = yield* setUp;
    const { ingestUrl } = yield* stack;
    const watching = yield* Effect.forEach(range(1, watcherLimit), () =>
      Effect.tap(watch(), welcomed),
    );

    const refused = yield* watch();
    const closed = yield* refused.closed;
    yield* Stack.post(ingestUrl, environmentId, "/stripe");

    expect(closed.code).toBe(CloseCode.full);
    expect(closed.reason).toContain(`${watcherLimit} watchers`);
    // Those already there are left alone, every one.
    for (const socket of watching) {
      expect((yield* changes(socket, 1))[0]!.kind).toBe("RequestReceived");
    }
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a watcher that closed, or was cut, does not stop the rest being sent rows",
  Effect.gen(function* () {
    const { environmentId, watch } = yield* setUp;
    const { ingestUrl } = yield* stack;
    const [closing, cut, staying] = yield* Effect.forEach([1, 2, 3], () =>
      Effect.tap(watch(), welcomed),
    );

    // The object completes the closing handshake (`webSocketClose`).
    expect((yield* closing!.close(1000)).code).toBe(1000);
    yield* cut!.cut;
    const received = yield* Stack.post(ingestUrl, environmentId, "/stripe");

    expect(yield* changes(staying!, 1)).toMatchObject([
      { sequence: 1, kind: "RequestReceived", subjectId: received.id },
    ]);
    // And the object is none the worse: the next watcher is welcomed.
    const next = yield* watch(0);
    expect(yield* welcomed(next)).toMatchObject({ after: 0, missed: false });
    expect(sequences(yield* changes(next, 1))).toEqual([1]);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a listener and a watcher on one environment: each keeps to its own, and the watcher sees the machine's attempt",
  Effect.gen(function* () {
    const { post, presence, listen, watch } = yield* setUpRouted();
    const listener = yield* listen;
    const watcher = yield* watch();
    yield* welcomed(watcher);
    // A watcher arriving takes nothing from the listener.
    expect(yield* presence).toMatchObject({ machine: "desk", online: true });

    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    expect((yield* listener.nextFrame)._tag).toBe("Waiting");
    const job = yield* takeJob(listener);
    // The machine's first `Take` made the destination's signing secret,
    // and the watcher is sent it before the machine has reported anything.
    const taken = yield* changesUntil(watcher, "SecretSet");
    yield* listener.send(outcomeFor(deliveryId));
    expect(yield* listener.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId,
      status: "delivered",
    });
    const found = [
      ...taken,
      ...(yield* changesUntil(watcher, "AttemptRecorded")),
    ];

    expect(job.deliveryId).toBe(deliveryId);
    expect(kinds(found)).toEqual([
      "RequestReceived",
      "DeliveryCreated",
      "SecretSet",
      "AttemptRecorded",
    ]);
    expect(Option.getOrThrow(eventOf(found[3]!))).toMatchObject({
      deliveryId,
      deliveryStatus: "delivered",
    });
    // The listener was never sent a watcher's frame, nor the watcher a
    // listener's.
    expect(yield* listener.pending).toEqual([]);
    expect(yield* watcher.pending).toEqual([]);
    expect(yield* presence).toMatchObject({ machine: "desk", online: true });
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "the dispatcher's first hand-out makes the destination's signing secret, and a watcher is sent it while the attempt is under way",
  Effect.gen(function* () {
    let release: () => void = () => {};
    heldUntil = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { post, watch, settled } = yield* setUpRouted({
      alsoDispatched: true,
      dispatchedPath: "/held",
    });
    const watcher = yield* watch();
    yield* welcomed(watcher);

    const received = yield* post(new TextEncoder().encode("{}"));
    const forDispatcher = received.deliveries[1]!;
    // `claimDelivery` is published: the row comes before any attempt.
    const found = yield* changesUntil(watcher, "SecretSet");
    expect(kinds(found)).toEqual([
      "RequestReceived",
      "DeliveryCreated",
      "DeliveryCreated",
      "SecretSet",
    ]);
    expect(found.at(-1)?.subjectId).toBe("destination/audit");

    release();
    expect((yield* settled(forDispatcher)).delivery.status).toBe("delivered");
    expect(kinds(yield* changesUntil(watcher, "AttemptRecorded"))).toEqual([
      "AttemptRecorded",
    ]);
  }).pipe(Effect.scoped),
  timeout,
);

/**
 * The next `count` frames a watcher is sent, each of which must be
 * `ListenerChanged`. A step that lets a listener in announces it once;
 * one that also retires a socket (replaced, taken over) announces that
 * socket's close too, once its machine answers the close: two. What comes
 * after the last step is a row, so a frame more than these is seen there.
 */
const listenerChanges = (socket: RelaySocket.RelaySocket, count: number) =>
  Effect.gen(function* () {
    for (let n = 0; n < count; n++) {
      expect((yield* socket.nextWatch)._tag).toBe("ListenerChanged");
    }
    return count;
  });

test(
  "every watcher is told when who is listening changes: let in, replaced, taken over, closed",
  Effect.gen(function* () {
    const { environmentId, presence, connect, watch } = yield* setUp;
    const { ingestUrl } = yield* stack;
    const [one, two] = yield* Effect.forEach([1, 2], () =>
      Effect.tap(watch(), welcomed),
    );
    const [desk, laptop] = yield* random(
      Effect.all([RelaySocket.newListener, RelaySocket.newListener]),
    );

    // A machine is let in: `fetch`.
    const first = yield* connect(desk, "desk");
    yield* first.nextFrame;
    yield* listenerChanges(one!, 1);
    yield* listenerChanges(two!, 1);
    expect(yield* presence).toMatchObject({ machine: "desk", online: true });

    // The same `dh listen` replaces its socket: let in, and the old one's
    // close.
    const again = yield* connect(desk, "desk");
    yield* again.nextFrame;
    expect((yield* first.closed).code).toBe(CloseCode.replaced);
    yield* listenerChanges(one!, 2);
    yield* listenerChanges(two!, 2);

    // Another machine takes over: let in, and the one it took over from
    // closes.
    const other = yield* connect(laptop, "laptop");
    yield* other.nextFrame;
    expect((yield* again.closed).code).toBe(CloseCode.superseded);
    yield* listenerChanges(one!, 2);
    yield* listenerChanges(two!, 2);
    expect(yield* presence).toMatchObject({ machine: "laptop" });

    // It closes: `webSocketClose`, and nobody is listening.
    yield* other.close(1000);
    yield* listenerChanges(one!, 1);
    yield* listenerChanges(two!, 1);
    expect(yield* presence).toBeNull();

    // A watcher's own close is no change of listener.
    yield* two!.close(1000);
    // And the stream of rows goes on as before.
    const received = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    expect(yield* changes(one!, 1)).toMatchObject([
      { kind: "RequestReceived", subjectId: received.id },
    ]);
    expect(yield* one!.pending).toEqual([]);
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

test(
  "a watcher's query that is not the relay's is refused with 400 by the object",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { address } = yield* setUp;

    const refused = yield* RelaySocket.handshake(
      `${apiUrl}${address}?${RelaySocket.watchQuery("later")}`,
    );

    expect(refused).toEqual({
      status: 400,
      body: "The relay's query is not valid.",
    });
  }),
  timeout,
);
