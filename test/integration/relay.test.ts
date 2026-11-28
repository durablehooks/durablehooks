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
 * `Take`, `Outcome`, a frame that is not one), `webSocketClose` (a clean
 * close, one with no code, a cut) and `alarm` (a delivery that falls due).
 * A delivery for the machine replayed through the API is offered to it
 * again over the same socket.
 * The object's own refusals of a request with no principal header, or one
 * that is not an upgrade, cannot be reached: only the API Worker calls its
 * `fetch`, and it checks both first.
 *
 * An eviction is waited for, since only time causes one, and then seen in
 * the object's log: a second instance started.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import {
  CloseCode,
  type Down,
  type Job,
  Outcome,
  ping,
  pong,
  Take,
  UpFrame,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Test from "@alchemy.run/test/Bun";
import { DateTime, Duration, Effect, Schedule, Schema } from "effect";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: anyone may listen anywhere.
process.env["DURABLEHOOKS_AUTH"] = "false";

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
  /** How many instances of this environment's object have started. */
  const starts = Stack.startsOf(objectLog, environmentId);
  return { environmentId, address, presence, connect, starts };
});

/**
 * Waits out an idle object's eviction: the local runtime evicts one after
 * 10 seconds with a socket open (measured when the relay was designed: not
 * at 9, at 10). Nothing may be sent meanwhile, or nothing is evicted; the
 * test then checks a new instance started.
 */
const evictionWait = Duration.seconds(12);

/** The dispatcher's destination, for a source routed to both kinds. */
let destination: ReturnType<typeof Bun.serve>;
const dispatched: Array<string> = [];
beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: (request) => {
      dispatched.push(request.headers.get("x-durablehooks-delivery-id") ?? "");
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
const setUpRouted = (options: { readonly alsoDispatched?: boolean } = {}) =>
  Effect.gen(function* () {
    const base = yield* setUp;
    const { apiUrl, ingestUrl } = yield* stack;
    const api = yield* Stack.client(apiUrl);
    const { environmentId } = base;
    yield* api.routing.apply({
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
        schedule: Schedule.spaced(Duration.millis(100)),
        times: 50,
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
  "after the object is evicted, the same socket is open and presence is right",
  Effect.gen(function* () {
    const { presence, connect, starts } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);
    const socket = yield* connect(listener, "desk");
    yield* socket.nextFrame;
    const before = yield* starts;

    yield* Effect.sleep(evictionWait);

    expect(socket.raw.readyState).toBe(WebSocket.OPEN);
    // The call wakes a fresh instance, which knows the socket from its tag
    // and attachment alone.
    const listening = yield* presence;
    expect(yield* starts).toBe(before + 1);
    expect(listening).toMatchObject({
      listener,
      machine: "desk",
      principal: { _tag: "Anyone" },
      online: true,
    });
    yield* socket.send(ping);
    expect(yield* socket.nextText).toBe(pong);
    yield* socket.send(new TextEncoder().encode(ping));
    expect(yield* socket.nextText).toBe(pong);
  }).pipe(Effect.scoped),
  timeout,
);

test(
  "a webhook for the machine: Waiting, Take gives the request to make, Outcome settles it",
  Effect.gen(function* () {
    const { post, detail, listen } = yield* setUpRouted();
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
  "an Outcome that arrives after the object was evicted is still recorded",
  Effect.gen(function* () {
    const { post, detail, listen, starts } = yield* setUpRouted();
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* takeJob(socket);
    const before = yield* starts;

    // The claim is a row, not anything the evicted instance held.
    yield* Effect.sleep(evictionWait);

    yield* socket.send(outcomeFor(deliveryId));
    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId,
      status: "delivered",
    });
    expect(yield* starts).toBe(before + 1);
    expect((yield* detail(deliveryId)).attempts).toHaveLength(1);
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

test(
  "a delivery nobody takes is offered again when it falls due: the alarm ran the sweep",
  Effect.gen(function* () {
    const { post, detail, listen } = yield* setUpRouted();
    const socket = yield* listen;
    const received = yield* post(new TextEncoder().encode("{}"));
    const deliveryId = received.deliveries[0]!;
    // The nudge that comes with the webhook. Not taken.
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    const due = (yield* detail(deliveryId)).delivery.dueAt;
    expect(due).not.toBeNull();

    // Nothing else sends `Waiting`: only the sweep, when the delivery falls
    // due 30 seconds after it was made, and only the object's alarm runs
    // the sweep.
    const again = yield* socket.nextFrameWithin(Duration.seconds(50));
    const arrived = yield* DateTime.now;

    expect(again._tag).toBe("Waiting");
    expect(
      DateTime.toEpochMillis(arrived) - DateTime.toEpochMillis(due!),
    ).toBeGreaterThanOrEqual(-1000);
    // Still the machine's to take, and looked at again later.
    const job = yield* takeJob(socket);
    expect(job.deliveryId).toBe(deliveryId);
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
      body: { _tag: "BadRequest", message: "Not an environment's identifier." },
    });
    expect(yield* get(address)).toEqual({
      status: 426,
      body: {
        _tag: "UpgradeRequired",
        message: "The relay is a WebSocket: connect with `dh listen`.",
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
        schedule: Schedule.spaced(Duration.millis(100)),
        times: 50,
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
  "an upgrade through the web origin is refused with 400, saying to use the API's address",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const { address, presence } = yield* setUp;
    const listener = yield* random(RelaySocket.newListener);

    const refused = yield* RelaySocket.handshake(
      `${webUrl}${address}?${RelaySocket.query(listener, "desk")}`,
    );

    expect(refused.status).toBe(400);
    expect(refused.body).toContain("the API's own address");
    expect(yield* presence).toBeNull();
  }),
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
