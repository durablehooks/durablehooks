/**
 * Delivery, end to end, on the stack run locally, for what only the real
 * runtime shows: routing is applied through the API, a webhook goes in
 * through ingest, crosses the queue, is sent by the dispatcher to a real
 * HTTP server in this process, byte for byte, and the attempt is read back
 * through the API. A pending delivery cancelled through the API is never
 * attempted again, refused once it has settled (a 409), and replayed after,
 * and one being sent is refused with a 409 that says so
 * (docs/definition.md, "Cancelling a delivery"); a timeline the
 * environment does not have is a 404.
 *
 * What the object decides (retries on the schedule, replays, signing,
 * issues, the timeline, what the lists and counts say) is tested on the
 * object itself, in Bun, on a test clock: `apps/environment/test`, on
 * `support/ObjectHarness.ts`.
 *
 * Six expected failures (`KnownGap.ts`), each a promise the product does
 * not keep yet: a destination that does not answer holds up a delivery to
 * another, since the dispatcher takes one batch at a time; a destination
 * is sent none of our own trace context, and a sender's `traceparent` as
 * sent; an attempt cut off, or refused, says so (workerd's fetch says only
 * "Transport error"); and routing the API refuses says why (its 400 is
 * empty).
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { createServer, type Server } from "node:net";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Effect, Option, Schedule, Schema } from "effect";
import { HttpClient } from "effect/http";
import { failing, gap } from "./KnownGap.ts";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it (the `open` lane, `Lanes.ts`): any
// environment can be used.

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = 3;

const { test, stack } = Stack.make();
const { timeout } = Stack;

/** What the destination server was sent. */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
}

let destination: ReturnType<typeof Bun.serve>;
const seen: Array<Seen> = [];
/** The keys of `/later/<key>` that now answer 200. */
const fixed = new Set<string>();
/** The keys of `/stalls/<key>` let answer; until then each attempt waits. */
const stalled = new Map<string, () => void>();
/** Lets `/hangs` answer: until then it does not, past any timeout. */
let letGo: () => void = () => {};
const hanging = new Promise<void>((resolve) => {
  letGo = resolve;
});

beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname,
        headers: Object.fromEntries(request.headers),
        body: new Uint8Array(await request.arrayBuffer()),
      });
      // Asks to be tried again in an hour until the test says it is fixed,
      // so a delivery to it waits, retrying, with nobody holding it.
      if (url.pathname.startsWith("/later/")) {
        const key = url.pathname.slice("/later/".length);
        return fixed.has(key)
          ? new Response("fixed")
          : new Response("busy", {
              status: 503,
              headers: { "retry-after": "3600" },
            });
      }
      // Holds each attempt until the test lets that key go, then 200.
      if (url.pathname.startsWith("/stalls/")) {
        const key = url.pathname.slice("/stalls/".length);
        await new Promise<void>((resolve) => stalled.set(key, resolve));
      }
      // Does not answer until the test lets it, and then answers 200.
      if (url.pathname === "/hangs") {
        await hanging;
      }
      return new Response("thanks");
    },
  });
});

afterAllBun(() => destination.stop(true));

/**
 * A destination that takes the connection and hangs up as the request
 * arrives, before any answer: an app that crashed mid-request.
 */
let dropper: { readonly port: number; readonly server: Server };

beforeAllBun(async () => {
  const server = createServer((socket) => {
    socket.on("data", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the dropping destination has no port");
  }
  dropper = { port: address.port, server };
});

afterAllBun(() => dropper.server.close());

const routingTo = (destinations: Record<string, string>) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: Object.fromEntries(
      Object.entries(destinations).map(([name, url]) => [name, { url }]),
    ),
    connections: Object.keys(destinations).map((name) => ({
      source: "stripe",
      destination: name,
    })),
  });

/** Sets an environment up with routing, and returns what a test needs. */
const setUp = (destinations: (base: string) => Record<string, string>) =>
  setUpWith((base) => routingTo(destinations(base)));

/** The same, with routing written out in full. */
const setUpWith = (definition: (base: string) => RoutingDefinition) =>
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* Stack.newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: definition(`http://localhost:${destination.port}`),
    });

    const post = (
      path: string,
      body: Uint8Array,
      headers?: Record<string, string>,
    ) =>
      Stack.post(ingestUrl, environmentId, path, {
        body,
        ...(headers === undefined ? {} : { headers }),
      });
    const settled = (deliveryId: DeliveryId) =>
      Stack.settled(api, environmentId, deliveryId);

    /** Waits for the destination server to have been sent this delivery. */
    const arrived = (deliveryId: DeliveryId) =>
      Effect.suspend(() =>
        seen.some(
          (request) =>
            request.headers["x-durablehooks-delivery-id"] === deliveryId,
        )
          ? Effect.void
          : Effect.fail("not yet" as const),
      ).pipe(
        Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 400 }),
      );

    return { api, environmentId, post, settled, arrived };
  });

test(
  "the API carries reviewed versions through to the routing owner, even with force",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const environmentId = yield* Stack.newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    const params = { environmentId };
    const payload = { definition: RoutingDefinition.empty, expectedVersion: 0 };
    const first = yield* api.routing.apply({ params, query: {}, payload });
    expect(first.version).toBe(1);
    const stale = yield* Effect.flip(
      api.routing.apply({ params, query: { force: "true" }, payload }),
    );
    expect(stale._tag).toBe("RoutingAhead");
    expect((yield* api.routing.get({ params })).version).toBe(1);
  }),
  timeout,
);

/** The arrivals of one delivery, in order. */
const arrivalsOf = (deliveryId: string) =>
  seen.filter(
    (request) => request.headers["x-durablehooks-delivery-id"] === deliveryId,
  );

test(
  "a routed webhook reaches its destination byte for byte, and the attempt is recorded",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp((base) => ({
      app: `${base}/hooks/stripe`,
    }));
    // Not valid UTF-8, so a body that was re-encoded as text would differ.
    const body = new Uint8Array([123, 0, 255, 254, 16, 128, 125]);

    const received = yield* post("/stripe/events", body);
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const detail = yield* settled(deliveryId);

    expect(detail.delivery.status).toBe("delivered");
    expect(detail.delivery.responseStatus).toBe(200);
    expect(detail.delivery.destination).toBe("app");
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });

    const arrived = seen.filter(
      (request) => request.headers["x-durablehooks-delivery-id"] === deliveryId,
    );
    expect(arrived).toHaveLength(1);
    expect(arrived[0]?.method).toBe("POST");
    expect(arrived[0]?.path).toBe("/hooks/stripe");
    expect(arrived[0]?.body).toEqual(body);
    // The source does not verify: its header as sent, ours beside it, and
    // nothing said of a verdict.
    expect(arrived[0]?.headers["stripe-signature"]).toBe("t=1,v1=abc");
    expect(arrived[0]?.headers["webhook-id"]).toBe(deliveryId);
    expect(arrived[0]?.headers["webhook-signature"]).toMatch(/^v1,/);
    expect(arrived[0]?.headers["x-durablehooks-verified"]).toBeUndefined();
    expect(arrived[0]?.headers["content-type"]).toBe("application/json");
    expect(arrived[0]?.headers["x-durablehooks-request-id"]).toBe(received.id);
    expect(arrived[0]?.headers["x-durablehooks-attempt"]).toBe("1");
  }),
  timeout,
);

test(
  "a destination that does not answer does not hold up a delivery to another destination",
  Effect.gen(function* () {
    const { post, settled, arrived } = yield* setUpWith((base) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          // Waits four seconds for an answer that does not come.
          hanging: { url: `${base}/hangs`, timeoutSeconds: 4 },
          prompt: { url: `${base}/ok` },
        },
        connections: [
          { source: "slow", destination: "hanging" },
          { source: "orders", destination: "prompt" },
        ],
      }),
    );
    const slow = yield* post("/slow", new TextEncoder().encode("{}"));
    const [hangingId] = slow.deliveries;
    if (hangingId === undefined) throw new Error("no delivery was created");
    yield* Effect.gen(function* () {
      // The hanging destination has its request: that delivery is being
      // sent, and its batch is waiting on it.
      yield* arrived(hangingId);
      const orders = yield* post("/orders", new TextEncoder().encode("{}"));
      const [promptId] = orders.deliveries;
      if (promptId === undefined) throw new Error("no delivery was created");

      // A delivery to an app that answers at once arrives in tens of
      // milliseconds here; half a second is ten times that. Nothing but
      // time can show it is held back, so this gap is the one window on
      // the clock in the file: too short only misses the gap closing,
      // since the test is expected to fail.
      const promptly = yield* arrived(promptId).pipe(
        Effect.timeoutOption("500 millis"),
      );
      yield* gap(() => expect(Option.isSome(promptly)).toBe(true));
    }).pipe(
      // The stack is this file's own and its tests run one after another,
      // so the queue holds only this test's two messages, and sends them a
      // batch at a time. The end-to-end layer shares one stack between
      // files, whose messages could make the local queue start a second
      // batch beside the first and send the prompt delivery in it, passing
      // this test.
      failing(
        "while a delivery waits on a destination that does not answer, the dispatcher takes no other batch: the other destination is sent its webhook only when the first gives up, four seconds later",
      ),
      // Let go however it ends, so a failure does not leave `/hangs` held.
      Effect.ensuring(Effect.sync(letGo)),
    );
    // The hanging attempt answered, and is not retried, so it holds up none
    // of the file's later tests. A test that could not see it settle fails,
    // expected gap or not.
    yield* settled(hangingId);
  }),
  timeout,
);

test(
  "the API refuses routing that is not valid with a message that names the problem",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const environmentId = yield* Stack.newEnvironment;
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );

    // A connection to a destination that is not defined: `ap`, not `app`.
    const refused = yield* Effect.promise(async () => {
      const response = await fetch(
        `${apiUrl}/v1/environments/${environmentId}/routing`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            destinations: { app: { url: "http://localhost:9/hooks/app" } },
            connections: [{ source: "stripe", destination: "ap" }],
          }),
        },
      );
      return { status: response.status, text: await response.text() };
    });

    expect(refused.status).toBe(400);
    yield* gap(() => expect(refused.text).toContain("ap"));
  }).pipe(
    failing(
      "the API answers 400 with an empty body: nothing says what is wrong (the same for every request it cannot decode)",
    ),
  ),
  timeout,
);

/** Durablehooks's own trace context, which W3C and Zipkin propagation add. */
const tracing = ["traceparent", "tracestate", "b3"];

/**
 * A webhook sent to ingest with this test's own trace context left off, so
 * whatever trace context arrives at the destination is not the sender's.
 */
const untraced = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.provideService(self, HttpClient.TracerPropagationEnabled, false);

test(
  "a destination is sent none of Durablehooks's own trace context",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));

    const received = yield* untraced(
      post("/stripe", new TextEncoder().encode('{"traced":false}')),
    );
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");
    // The sender sent none.
    const stored = yield* api.requests.get({
      params: { environmentId, requestId: RequestId.make(received.id) },
    });
    expect(
      tracing.filter((name) => stored.headers[name] !== undefined),
    ).toEqual([]);

    const [arrived] = arrivalsOf(deliveryId);
    if (arrived === undefined) throw new Error("the delivery did not arrive");
    yield* gap(() =>
      expect(
        tracing.filter((name) => arrived.headers[name] !== undefined),
      ).toEqual([]),
    );
  }).pipe(
    failing(
      "the dispatcher's own `b3` and `traceparent` reach the destination (docs/definition.md documents the traceparent)",
    ),
  ),
  timeout,
);

test(
  "a sender's own traceparent reaches the destination unchanged",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp((base) => ({ app: `${base}/ok` }));
    const theirs = {
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: "acme=00f067aa0ba902b7",
    };

    const received = yield* untraced(
      post("/stripe", new TextEncoder().encode('{"traced":true}'), {
        "content-type": "application/json",
        ...theirs,
      }),
    );
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");

    const [arrived] = arrivalsOf(deliveryId);
    if (arrived === undefined) throw new Error("the delivery did not arrive");
    yield* gap(() =>
      expect({
        traceparent: arrived.headers["traceparent"],
        tracestate: arrived.headers["tracestate"],
      }).toEqual(theirs),
    );
  }).pipe(
    failing(
      "the sender's traceparent is replaced by the dispatcher's own; it is stored as sent, but not forwarded as sent",
    ),
  ),
  timeout,
);

/** Why each of a delivery's attempts could not reach its destination. */
const unreachableReasons = (
  attempts: ReadonlyArray<{
    readonly outcome: { readonly _tag: string; readonly reason?: string };
  }>,
) =>
  attempts.map((attempt) =>
    attempt.outcome._tag === "Unreachable"
      ? (attempt.outcome.reason ?? "")
      : "",
  );

test(
  "an attempt cut off by the destination says the connection was closed",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp(() => ({
      app: `http://localhost:${dropper.port}/hooks/app`,
    }));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const detail = yield* settled(deliveryId);
    expect(detail.delivery.status).toBe("failed");
    expect(detail.attempts.map((attempt) => attempt.outcome._tag)).toEqual(
      Array.from({ length: attemptsUntilFailed }, () => "Unreachable"),
    );
    const reasons = unreachableReasons(detail.attempts);

    yield* gap(() => {
      for (const reason of reasons) {
        expect(reason).toMatch(/closed|reset|hung up|ended/i);
      }
    });
  }).pipe(
    failing(
      "the attempt says only `Transport error (POST <url>)`, the same as for a port nothing listens on: workerd's fetch gives no cause (`dh listen`'s Bun does, `adapters/http/test/HttpSender.test.ts`)",
    ),
  ),
  timeout,
);

test(
  "an attempt at a port nothing listens on says the connection was refused",
  Effect.gen(function* () {
    // Port 1 is reserved and nothing listens on it.
    const { post, settled } = yield* setUp(() => ({
      app: "http://localhost:1/hooks/nobody",
    }));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const detail = yield* settled(deliveryId);
    expect(detail.delivery.status).toBe("failed");
    const reasons = unreachableReasons(detail.attempts);
    expect(reasons).toHaveLength(attemptsUntilFailed);

    yield* gap(() => {
      for (const reason of reasons) {
        expect(reason).toMatch(/refused/i);
      }
    });
  }).pipe(
    failing(
      "the attempt says only `Transport error (POST <url>)`, the same as for a dropped connection: workerd's fetch gives no cause (`dh listen`'s Bun does, `adapters/http/test/HttpSender.test.ts`)",
    ),
  ),
  timeout,
);

test(
  "a timeline of a request the environment does not have, and an attempt its delivery does not have, are 404",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    yield* settled(deliveryId);

    const noRequest = yield* api.timeline
      .request({
        params: {
          environmentId,
          requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        },
      })
      .pipe(Effect.flip);
    const noAttempt = yield* api.timeline
      .attempt({
        params: {
          environmentId,
          deliveryId,
          attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        },
      })
      .pipe(Effect.flip);
    const status = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/deliveries/${deliveryId}/attempts/att_01JDK3V8Q2Z5X7W9B4N6M0R1TC`,
    ).pipe(
      Effect.map((response) => response.status),
      Effect.orDie,
    );

    expect(noRequest).toMatchObject({ _tag: "RequestNotFound" });
    expect(noAttempt).toMatchObject({ _tag: "AttemptNotFound", deliveryId });
    expect(status).toBe(404);
  }),
  timeout,
);

test(
  "a retrying delivery cancelled through the API is never attempted again, refused twice, and replayed",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/later/cancel-one`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const get = api.deliveries.get({ params: { environmentId, deliveryId } });
    // Its first attempt answered, asking for an hour: pending, held by no
    // one, waiting.
    yield* Stack.eventually(
      get,
      (detail) =>
        detail.delivery.attemptCount === 1 &&
        detail.delivery.claimedUntil === null,
      "the first attempt was not recorded",
    );

    const cancelled = yield* api.deliveries.cancel({
      params: { environmentId, deliveryId },
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.dueAt).toBeNull();
    expect(cancelled.completedAt).not.toBeNull();
    expect(cancelled.attemptCount).toBe(1);

    // Settled: cancelling again is refused, and says it.
    const again = yield* api.deliveries
      .cancel({ params: { environmentId, deliveryId } })
      .pipe(Effect.flip);
    expect(again).toMatchObject({
      _tag: "DeliverySettled",
      id: deliveryId,
      status: "cancelled",
    });
    const nothing = yield* api.deliveries
      .cancel({
        params: {
          environmentId,
          deliveryId: "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1ZZ" as DeliveryId,
        },
      })
      .pipe(Effect.flip);
    expect(nothing).toMatchObject({ _tag: "DeliveryNotFound" });

    // Listed and counted as cancelled, and as nothing else.
    const listed = yield* api.deliveries.list({
      params: { environmentId },
      query: { status: "cancelled" },
    });
    expect(listed.items.map((item) => item.id)).toEqual([deliveryId]);
    const pendingNow = yield* api.deliveries.count({
      params: { environmentId },
      query: { status: "pending" },
    });
    expect(pendingNow).toEqual({ count: 0, more: false });

    // Replayed once its destination answers: one more attempt, delivered.
    fixed.add("cancel-one");
    const replayed = yield* api.deliveries.replay({
      params: { environmentId, deliveryId },
    });
    expect(replayed.status).toBe("pending");
    const delivered = yield* settled(deliveryId);
    expect(delivered.delivery.status).toBe("delivered");
    expect(delivered.attempts.map((attempt) => attempt.number)).toEqual([1, 2]);
  }),
  timeout,
);

test(
  "a delivery being sent is not cancelled: refused with a 409 that says so",
  Effect.gen(function* () {
    const { api, environmentId, post, settled, arrived } = yield* setUp(
      (base) => ({ app: `${base}/stalls/cancel-sending` }),
    );
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    // The dispatcher holds it while its destination has not answered.
    yield* arrived(deliveryId);

    // The client decodes `DeliverySending` only from the 409 the API
    // declares for it.
    const sending = yield* api.deliveries
      .cancel({ params: { environmentId, deliveryId } })
      .pipe(Effect.flip);
    expect(sending).toMatchObject({
      _tag: "DeliverySending",
      id: deliveryId,
      message: "This delivery is being sent. Try again in a moment.",
    });

    stalled.get("cancel-sending")?.();
    const delivered = yield* settled(deliveryId);
    expect(delivered.delivery.status).toBe("delivered");
  }),
  timeout,
);
