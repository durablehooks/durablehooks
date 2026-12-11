/**
 * Delivery, end to end, on the stack run locally: routing is applied through
 * the API, a webhook goes in through ingest, crosses the queue, is sent by
 * the dispatcher to a real HTTP server in this process, and the attempt is
 * read back through the API. A failed attempt is retried, on waits of a
 * second set for these tests, through the object's alarm and the queue.
 * A delivery or a request replayed through the API is sent again the same
 * way, and a destination given a new URL reaches a delivery waiting for
 * its retry. A destination that does not answer holds up a delivery to
 * another, since the dispatcher takes one batch at a time: an expected
 * failure (`KnownGap.ts`). A source routed to more destinations, or a bulk
 * replay of more deliveries, than one statement of the object's SQLite can
 * store is stored whole: only workerd has that limit, so only this layer
 * shows it.
 *
 * Every delivery is signed as it is handed out (docs/signatures.md): ours
 * under `webhook-*`, checked here with `node:crypto` as a Standard
 * Webhooks library checks it, against the secret the API reveals; a
 * retry's and a replay's with the same id and a later time; both secrets'
 * while one is rolled. A source verified as Stripe is delivered with a
 * Stripe signature made at the attempt, on its retry too; a GitHub one's
 * header as sent; one that failed in report mode as sent, and said to.
 *
 * Then the request's timeline read back (docs/timeline.md): a delivery
 * retried until it failed and replayed, its stages and its lane step by
 * step, who asked for the replay, and an attempt whole, with the headers
 * its response carried and what was sent, our signature described by its
 * secret's last four and never by its value.
 *
 * A pending delivery cancelled by hand through the API is never attempted
 * again, refused while it is being sent and once it has settled, and
 * replayed after (docs/definition.md, "Cancelling a delivery").
 *
 * Four more expected failures, each a promise the product does not keep
 * yet: a destination is sent none of our own trace context, and a sender's
 * `traceparent` as sent; an attempt cut off, or refused, says so (workerd's
 * fetch says only "Transport error"); and routing the API refuses says why
 * (its 400 is empty).
 *
 * And issues (docs/definition.md, "Issues"): a destination's failures of
 * one kind grouped as they are recorded, counted by attempt and by
 * delivery, resolved by the next delivery to it that succeeds, and
 * acknowledged and resolved by hand through the API.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:net";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { DateTime, Effect, Option, Redacted, Schedule, Schema } from "effect";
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
/** The deliveries `/flaky` has already refused once. */
const refusedOnce = new Set<string>();
/** The deliveries `/asks-later` has already asked to wait. */
const askedOnce = new Set<string>();
/** The keys of `/until-fixed/<key>` that now answer 200. */
const fixed = new Set<string>();
/** The keys of `/stalls/<key>` let answer; until then each attempt waits. */
const stalled = new Map<string, () => void>();
/** Lets `/held` answer: until then it keeps the attempt waiting. */
let release: () => void = () => {};
const held = new Promise<void>((resolve) => {
  release = resolve;
});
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
      if (url.pathname === "/broken") {
        return new Response("not today", { status: 500 });
      }
      // Fails until the test says it is fixed, saying so in its headers:
      // a header of its own, and a cookie, whose value is never kept.
      if (url.pathname.startsWith("/answers/")) {
        const key = url.pathname.slice("/answers/".length);
        const headers = {
          "x-answered-by": "destination-7",
          "set-cookie": "session=a-session-the-destination-keeps",
        };
        return fixed.has(key)
          ? new Response("fixed", { headers })
          : new Response("still broken", { status: 500, headers });
      }
      // Fails until the test says it is fixed.
      if (url.pathname.startsWith("/until-fixed/")) {
        const key = url.pathname.slice("/until-fixed/".length);
        return fixed.has(key)
          ? new Response("fixed")
          : new Response("still broken", { status: 500 });
      }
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
      // Keeps the attempt waiting until the test lets it go, then answers.
      if (url.pathname.startsWith("/stalls/")) {
        const key = url.pathname.slice("/stalls/".length);
        await new Promise<void>((resolve) => stalled.set(key, resolve));
        return new Response("at last");
      }
      // Fails, once the test lets it answer.
      if (url.pathname === "/held") {
        await held;
        return new Response("moved away", { status: 503 });
      }
      // Does not answer until the test lets it, and then answers 200.
      if (url.pathname === "/hangs") {
        await hanging;
      }
      // Fails each delivery's first attempt, and answers every other.
      if (url.pathname === "/flaky") {
        const id = request.headers.get("x-durablehooks-delivery-id") ?? "";
        if (!refusedOnce.has(id)) {
          refusedOnce.add(id);
          return new Response("try again", { status: 503 });
        }
      }
      // Asks each delivery's first attempt to come back in a second, the
      // least a `Retry-After` can ask, longer than the schedule's 20 ms, and
      // answers every other.
      if (url.pathname === "/asks-later") {
        const id = request.headers.get("x-durablehooks-delivery-id") ?? "";
        if (!askedOnce.has(id)) {
          askedOnce.add(id);
          return new Response("busy", {
            status: 503,
            headers: { "retry-after": "1" },
          });
        }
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

/** A destination's URL, or its URL and who sends to it. */
type DestinationSpec =
  | string
  | { readonly url: string; readonly via: "listen" }
  | { readonly url: string; readonly retries: number };

const routingTo = (destinations: Record<string, DestinationSpec>) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: Object.fromEntries(
      Object.entries(destinations).map(([name, spec]) => [
        name,
        typeof spec === "string" ? { url: spec } : spec,
      ]),
    ),
    connections: Object.keys(destinations).map((name) => ({
      source: "stripe",
      destination: name,
    })),
  });

/** Sets an environment up with routing, and returns what a test needs. */
const setUp = (
  destinations: (base: string) => Record<string, DestinationSpec>,
) => setUpWith((base) => routingTo(destinations(base)));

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
  "each destination gets its own delivery, and one failing does not fail the others",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
      broken: `${base}/broken`,
      // Port 1 is reserved and nothing listens on it.
      gone: "http://localhost:1/nothing",
    }));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const details = yield* Effect.forEach(received.deliveries, settled, {
      concurrency: "unbounded",
    });
    const byDestination = Object.fromEntries(
      details.map((detail) => [detail.delivery.destination, detail]),
    );

    expect(received.deliveries).toHaveLength(3);
    expect(byDestination["app"]?.delivery.status).toBe("delivered");
    expect(byDestination["app"]?.attempts).toHaveLength(1);
    expect(byDestination["broken"]?.delivery.status).toBe("failed");
    expect(byDestination["broken"]?.delivery.responseStatus).toBe(500);
    expect(byDestination["broken"]?.delivery.attemptCount).toBe(
      attemptsUntilFailed,
    );
    expect(
      byDestination["broken"]?.attempts.map((attempt) => attempt.number),
    ).toEqual([1, 2, 3]);
    expect(byDestination["gone"]?.delivery.status).toBe("failed");
    expect(
      byDestination["gone"]?.attempts.map((attempt) => attempt.outcome._tag),
    ).toEqual(["Unreachable", "Unreachable", "Unreachable"]);
    // Each attempt reached the destination, numbered.
    const brokenId = byDestination["broken"]?.delivery.id;
    expect(
      seen
        .filter(
          (request) =>
            request.headers["x-durablehooks-delivery-id"] === brokenId,
        )
        .map((request) => request.headers["x-durablehooks-attempt"]),
    ).toEqual(["1", "2", "3"]);
  }),
  { timeout: 120_000 },
);

test(
  "a destination's own retries, and its Retry-After, decide when and whether it is tried again",
  Effect.gen(function* () {
    const { post, settled } = yield* setUpWith((base) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          busy: { url: `${base}/asks-later` },
          once: { url: `${base}/broken`, retries: 0 },
        },
        connections: [
          { source: "stripe", destination: "busy" },
          { source: "stripe", destination: "once" },
        ],
      }),
    );

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const details = yield* Effect.forEach(received.deliveries, settled, {
      concurrency: "unbounded",
    });
    const byDestination = Object.fromEntries(
      details.map((detail) => [detail.delivery.destination, detail]),
    );

    // No retries: failed at its first failed attempt.
    expect(byDestination["once"]?.delivery.status).toBe("failed");
    expect(byDestination["once"]?.attempts).toHaveLength(1);

    // Tried again no sooner than its answer asked, a second, though the
    // schedule's wait is 20 ms.
    const busy = byDestination["busy"];
    expect(busy?.delivery.status).toBe("delivered");
    expect(busy?.attempts).toHaveLength(2);
    const [first, second] = busy?.attempts ?? [];
    if (first === undefined || second === undefined) throw new Error();
    const firstEnded =
      DateTime.toEpochMillis(first.startedAt) + first.durationMillis;
    expect(
      DateTime.toEpochMillis(second.startedAt) - firstEnded,
    ).toBeGreaterThanOrEqual(1000);
  }),
  { timeout: 60_000 },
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
  "a destination that fails once and then answers is delivered on its retry",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp((base) => ({
      app: `${base}/flaky`,
    }));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const detail = yield* settled(deliveryId);

    expect(detail.delivery.status).toBe("delivered");
    expect(detail.delivery.attemptCount).toBe(2);
    expect(detail.delivery.retries).toBe(1);
    expect(
      detail.attempts.map((attempt) => [
        attempt.number,
        attempt.outcome._tag === "Responded" ? attempt.outcome.status : null,
        attempt.url,
      ]),
    ).toEqual([
      [1, 503, detail.delivery.url],
      [2, 200, detail.delivery.url],
    ]);
    const arrived = seen.filter(
      (request) => request.headers["x-durablehooks-delivery-id"] === deliveryId,
    );
    expect(
      arrived.map((request) => request.headers["x-durablehooks-attempt"]),
    ).toEqual(["1", "2"]);
  }),
  timeout,
);

test(
  "a destination sent via listen is stored and waits, and is never sent from the cloud",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
      mine: { url: `${base}/mine`, via: "listen" },
    }));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [appId, mineId] = received.deliveries;
    if (appId === undefined || mineId === undefined) {
      throw new Error("a delivery was not created");
    }
    const app = yield* settled(appId);
    const mine = yield* api.deliveries.get({
      params: { environmentId, deliveryId: mineId },
    });

    expect(app.delivery.status).toBe("delivered");
    expect(app.delivery.via).toBe("dispatch");
    expect(mine.delivery.status).toBe("pending");
    expect(mine.delivery.via).toBe("listen");
    expect(mine.attempts).toEqual([]);
    // The dispatcher's delivery has been sent, so a message for the other
    // would have been taken by now if one had been queued.
    expect(
      seen.filter(
        (request) => request.headers["x-durablehooks-delivery-id"] === mineId,
      ),
    ).toEqual([]);
    expect(seen.filter((request) => request.path === "/mine")).toEqual([]);
  }),
  timeout,
);

test(
  "a webhook from a source with no connection is stored and sent nowhere",
  Effect.gen(function* () {
    const { api, environmentId, post } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));

    const received = yield* post("/github", new TextEncoder().encode("{}"));
    const requests = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    const deliveries = yield* api.deliveries.list({
      params: { environmentId },
      query: {},
    });

    expect(received.deliveries).toEqual([]);
    expect(requests.items.map((item) => String(item.id))).toEqual([
      received.id,
    ]);
    expect(deliveries.items).toEqual([]);
  }),
  timeout,
);

test(
  "what the dashboard reads follows what was delivered: lists, a request's deliveries, and the counts",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/hooks/stripe`,
      crm: `${base}/broken`,
    }));
    const body = new TextEncoder().encode('{"type":"invoice.paid"}');

    const routed = yield* post("/stripe/invoices", body);
    const unrouted = yield* post("/linear", body);
    for (const deliveryId of routed.deliveries) {
      yield* settled(deliveryId);
    }

    const all = yield* api.requests.list({
      params: { environmentId },
      query: {},
    });
    const failing = yield* api.requests.list({
      params: { environmentId },
      query: { deliveries: "failed" },
    });
    const sentNowhere = yield* api.requests.list({
      params: { environmentId },
      query: { deliveries: "none" },
    });
    const fromStripe = yield* api.requests.list({
      params: { environmentId },
      query: { source: "stripe", since: DateTime.makeUnsafe(0) },
    });
    const owed = yield* api.requests.deliveries({
      params: {
        environmentId,
        requestId: all.items[1]?.id ?? all.items[0]!.id,
      },
    });
    const failed = yield* api.deliveries.list({
      params: { environmentId },
      query: { status: "failed" },
    });
    const toApp = yield* api.deliveries.list({
      params: { environmentId },
      query: { destination: "app" },
    });
    const hour = yield* api.activity.get({
      params: { environmentId },
      query: { window: "1h" },
    });

    expect(all.items.map((item) => [String(item.id), item.source])).toEqual([
      [unrouted.id, "linear"],
      [routed.id, "stripe"],
    ]);
    expect(all.items.map((item) => item.deliveries)).toEqual([
      { pending: 0, delivered: 0, failed: 0, cancelled: 0 },
      { pending: 0, delivered: 1, failed: 1, cancelled: 0 },
    ]);
    expect(failing.items.map((item) => String(item.id))).toEqual([routed.id]);
    expect(sentNowhere.items.map((item) => String(item.id))).toEqual([
      unrouted.id,
    ]);
    expect(fromStripe.items.map((item) => String(item.id))).toEqual([
      routed.id,
    ]);
    expect(
      owed.map((each) => [
        each.delivery.destination,
        each.delivery.status,
        each.attempts.length,
        each.delivery.lastOutcome,
      ]),
    ).toEqual([
      ["app", "delivered", 1, "Responded"],
      ["crm", "failed", attemptsUntilFailed, "Responded"],
    ]);
    expect(failed.items.map((item) => item.destination)).toEqual(["crm"]);
    expect(toApp.items.map((item) => item.status)).toEqual(["delivered"]);
    expect(hour.received).toBe(2);
    expect(hour.delivered).toBe(1);
    expect(hour.failed).toBe(1);
    expect(hour.retried).toBe(attemptsUntilFailed - 1);
    expect(hour.pending).toBe(0);
    expect(hour.responseMillis).not.toBeNull();
    expect(hour.steps).toHaveLength(12);
    expect(hour.sources).toEqual([
      {
        source: "linear",
        received: 1,
        held: 0,
        delivered: 0,
        failed: 0,
        retried: 0,
        pending: 0,
        retrying: 0,
      },
      {
        source: "stripe",
        received: 1,
        held: 0,
        delivered: 1,
        failed: 1,
        retried: 2,
        pending: 0,
        retrying: 0,
      },
    ]);
    expect(
      hour.destinations.map(({ destination, delivered, failed, retried }) => ({
        destination,
        delivered,
        failed,
        retried,
      })),
    ).toEqual([
      { destination: "crm", delivered: 0, failed: 1, retried: 2 },
      { destination: "app", delivered: 1, failed: 0, retried: 0 },
    ]);
    // How each stands now, read past the counts: nothing waits on either,
    // and what each last answered.
    expect(
      hour.destinations.map(
        ({ destination, pending, retrying, lastAttempt }) => [
          destination,
          pending,
          retrying,
          lastAttempt?.outcome,
          lastAttempt?.status,
        ],
      ),
    ).toEqual([
      ["crm", 0, 0, "Responded", 500],
      ["app", 0, 0, "Responded", 200],
    ]);
  }),
  { timeout: 120_000 },
);

test(
  "a failed delivery replayed once its destination answers is delivered, as one more attempt of the same delivery",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/until-fixed/replay-one`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const failed = yield* settled(deliveryId);
    expect(failed.delivery.status).toBe("failed");

    fixed.add("replay-one");
    const replayed = yield* api.deliveries.replay({
      params: { environmentId, deliveryId },
    });
    const delivered = yield* settled(deliveryId);

    expect(replayed.id).toBe(deliveryId);
    expect(replayed.status).toBe("pending");
    expect(delivered.delivery.status).toBe("delivered");
    expect(delivered.delivery.attemptCount).toBe(attemptsUntilFailed + 1);
    expect(delivered.attempts.map((attempt) => attempt.number)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      seen
        .filter(
          (request) =>
            request.headers["x-durablehooks-delivery-id"] === deliveryId,
        )
        .map((request) => request.headers["x-durablehooks-attempt"]),
    ).toEqual(["1", "2", "3", "4"]);
  }),
  { timeout: 120_000 },
);

test(
  "the count of failed deliveries is of those failed now: one once retries run out, none once it is replayed and delivered",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/until-fixed/count-failed`,
    }));
    const failedNow = api.deliveries.count({
      params: { environmentId },
      query: { status: "failed" },
    });
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    yield* settled(deliveryId);
    const failed = yield* failedNow;
    const toApp = yield* api.deliveries.count({
      params: { environmentId },
      query: { status: "failed", destination: "app" },
    });
    const toNowhere = yield* api.deliveries.count({
      params: { environmentId },
      query: { status: "failed", destination: "nowhere" },
    });

    fixed.add("count-failed");
    yield* api.deliveries.replay({ params: { environmentId, deliveryId } });
    yield* settled(deliveryId);
    const afterReplay = yield* failedNow;
    const delivered = yield* api.deliveries.count({
      params: { environmentId },
      query: { status: "delivered" },
    });

    expect(failed).toEqual({ count: 1, more: false });
    expect(toApp).toEqual({ count: 1, more: false });
    expect(toNowhere).toEqual({ count: 0, more: false });
    expect(afterReplay).toEqual({ count: 0, more: false });
    expect(delivered).toEqual({ count: 1, more: false });
  }),
  { timeout: 120_000 },
);

test(
  "the failed deliveries are replayed in bulk: the ids come back, and no cursor when none is left",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/until-fixed/replay-bulk`,
      ok: `${base}/ok`,
    }));
    const first = yield* post("/stripe", new TextEncoder().encode("{}"));
    const second = yield* post("/stripe", new TextEncoder().encode("{}"));
    const all = [...first.deliveries, ...second.deliveries];
    const details = yield* Effect.forEach(all, settled, {
      concurrency: "unbounded",
    });
    const failed = details
      .filter((detail) => detail.delivery.status === "failed")
      .map((detail) => detail.delivery.id);
    expect(failed).toHaveLength(2);

    fixed.add("replay-bulk");
    const batch = yield* api.deliveries.replayMatching({
      params: { environmentId },
      payload: { status: "failed", destination: "app" },
    });
    const after = yield* Effect.forEach(batch.replayed, settled, {
      concurrency: "unbounded",
    });

    expect([...batch.replayed].sort()).toEqual([...failed].sort());
    expect(batch.next).toBeNull();
    expect(after.map((detail) => detail.delivery.status)).toEqual([
      "delivered",
      "delivered",
    ]);
  }),
  { timeout: 120_000 },
);

test(
  "a request routing sent nowhere, replayed once routing connects its source, is given its delivery",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));
    const received = yield* post("/github", new TextEncoder().encode("{}"));
    expect(received.deliveries).toEqual([]);
    const requestId = RequestId.make(received.id);
    const nothing = yield* api.requests.replay({
      params: { environmentId, requestId },
      payload: {},
    });

    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: `http://localhost:${destination.port}/ok` },
        },
        connections: [{ source: "github", destination: "app" }],
      }),
    });
    const replayed = yield* api.requests.replay({
      params: { environmentId, requestId },
      payload: {},
    });
    const [created] = replayed;
    if (created === undefined) throw new Error("no delivery was created");
    const delivered = yield* settled(created.id);
    const sentNowhere = yield* api.requests.list({
      params: { environmentId },
      query: { deliveries: "none" },
    });

    expect(nothing).toEqual([]);
    expect(created.destination).toBe("app");
    expect(created.requestId).toBe(requestId);
    expect(delivered.delivery.status).toBe("delivered");
    expect(sentNowhere.items).toEqual([]);
  }),
  { timeout: 120_000 },
);

test(
  "a destination given a new URL reaches a delivery waiting for its retry, and the attempt says where it went",
  Effect.gen(function* () {
    const { api, environmentId, post, settled, arrived } = yield* setUp(
      (base) => ({ app: `${base}/held` }),
    );
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");

    // The first attempt is at the destination, and fails only once routing
    // has moved it, so its retry is handed out after the change.
    yield* arrived(deliveryId);
    const moved = `http://localhost:${destination.port}/moved`;
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: routingTo({ app: moved }),
    });
    release();
    const detail = yield* settled(deliveryId);

    expect(detail.delivery.status).toBe("delivered");
    expect(detail.delivery.url).toBe(moved);
    expect(detail.attempts.map((attempt) => attempt.url)).toEqual([
      `http://localhost:${destination.port}/held`,
      moved,
    ]);
  }),
  timeout,
);

test(
  "a destination connected one at a time is delivered to, and a file applied whole may not leave it out unless forced",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));
    const hooks = `http://localhost:${destination.port}/connected`;

    // Connected: a new destination, and `hello` sent to it.
    const connected = yield* api.routing.connect({
      params: { environmentId },
      payload: { source: "hello", destination: "hooks", url: hooks },
    });
    const received = yield* post("/hello", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const delivered = yield* settled(deliveryId);

    expect(connected.version).toBe(2);
    expect(connected.added.destinations.map(String)).toEqual(["hooks"]);
    expect(connected.added.connections).toMatchObject([
      { source: "hello", destination: "hooks" },
    ]);
    // What was applied whole is still there beside it.
    expect(connected.definition.connections).toHaveLength(2);
    expect(delivered.delivery.destination).toBe("hooks");
    expect(delivered.delivery.status).toBe("delivered");
    expect(delivered.attempts[0]?.url).toBe(hooks);

    // The same again changes nothing.
    const again = yield* api.routing.connect({
      params: { environmentId },
      payload: { source: "hello", destination: "hooks", url: hooks },
    });
    expect(again.version).toBe(2);

    // A name taken, by another URL: refused, and nothing changes.
    const taken = yield* api.routing
      .connect({
        params: { environmentId },
        payload: {
          source: "github",
          destination: "hooks",
          url: `http://localhost:${destination.port}/elsewhere`,
        },
      })
      .pipe(Effect.flip);
    expect(taken).toMatchObject({ _tag: "DestinationExists", name: "hooks" });

    // A file that leaves it out: refused, naming it, and nothing changes.
    const file = routingTo({ app: `http://localhost:${destination.port}/ok` });
    const ahead = yield* api.routing
      .apply({ query: {}, params: { environmentId }, payload: file })
      .pipe(Effect.flip);
    const unchanged = yield* api.routing.get({ params: { environmentId } });
    expect(ahead).toMatchObject({
      _tag: "RoutingAhead",
      version: 2,
      destinations: [{ name: "hooks", url: hooks, via: "dispatch" }],
      connections: [{ source: "hello", destination: "hooks" }],
    });
    expect(unchanged.version).toBe(2);

    // A file that has it: applied, and nothing is added outside it.
    const caughtUp = yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: `http://localhost:${destination.port}/ok` },
          hooks: { url: hooks },
        },
        connections: [
          { source: "stripe", destination: "app" },
          { source: "hello", destination: "hooks" },
        ],
      }),
    });
    expect(caughtUp.version).toBe(3);
    expect(caughtUp.added.destinations).toEqual([]);
    expect(caughtUp.added.connections).toEqual([]);

    // Connected again, then forced: the file replaces routing, and what
    // was connected is gone.
    yield* api.routing.connect({
      params: { environmentId },
      payload: { source: "github", destination: "hooks" },
    });
    const forced = yield* api.routing.apply({
      query: { force: "true" },
      params: { environmentId },
      payload: file,
    });
    expect(forced.version).toBe(5);
    expect(Object.keys(forced.definition.destinations)).toEqual(["app"]);
    expect(forced.added.connections).toEqual([]);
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

/**
 * `count` destinations, `d0` to `d<count - 1>`, each as `spec`. A Durable
 * Object's SQLite binds at most 100 values a statement, and a delivery's
 * row alone is 19: these are more than one statement can store.
 */
const many = (count: number, spec: DestinationSpec) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`d${index}`, spec]),
  );

test(
  "a source routed to 25 destinations is stored with a delivery to each, and each is delivered",
  Effect.gen(function* () {
    const { post, settled } = yield* setUp((base) => many(25, `${base}/ok`));

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const details = yield* Effect.forEach(received.deliveries, settled, {
      concurrency: 5,
    });

    expect(received.deliveries).toHaveLength(25);
    expect(details.map((detail) => detail.delivery.destination).sort()).toEqual(
      Object.keys(many(25, "")).sort(),
    );
    expect(details.map((detail) => detail.delivery.status)).toEqual(
      Array.from({ length: 25 }, () => "delivered"),
    );
  }),
  { timeout: 120_000 },
);

test(
  "the largest bulk replay, 100 failed deliveries in one call, is stored whole",
  Effect.gen(function* () {
    // Port 1 is reserved and nothing listens on it, so each fails fast,
    // and with no retries a delivery fails at its one attempt: a hundred
    // attempts to fail them, not three hundred. Twenty webhooks to five
    // destinations each: each stored in one statement, so the replay is
    // the first write of a hundred at once.
    const { api, environmentId, post } = yield* setUp(() =>
      many(5, { url: "http://localhost:1/nothing", retries: 0 }),
    );
    const received = yield* Effect.forEach(
      Array.from({ length: 20 }),
      () => post("/stripe", new TextEncoder().encode("{}")),
      { concurrency: 5 },
    );
    const all = received.flatMap((each) => each.deliveries);
    expect(all).toHaveLength(100);
    // Settled once none is pending: one read, not a hundred.
    yield* Stack.eventually(
      api.deliveries.list({
        params: { environmentId },
        query: { status: "pending" },
      }),
      (page) => page.items.length === 0,
      "deliveries to port 1 are still pending",
    );

    const batch = yield* api.deliveries.replayMatching({
      params: { environmentId },
      payload: { status: "failed" },
    });

    // Only failed deliveries are replayed: so all hundred failed, and all
    // are reopened in the one call.
    expect([...batch.replayed].sort()).toEqual([...all].sort());
    expect(batch.next).toBeNull();
  }),
  { timeout: 120_000 },
);

// Signing, as a delivery is handed out.

const app = DestinationName.make("app");

/** The arrivals of one delivery, in order. */
const arrivalsOf = (deliveryId: string) =>
  seen.filter(
    (request) => request.headers["x-durablehooks-delivery-id"] === deliveryId,
  );

/** Each `v1,` signature in a Standard Webhooks header. */
const signaturesIn = (header: string | undefined) =>
  (header ?? "").split(" ").filter((entry) => entry !== "");

/**
 * Whether a Standard Webhooks library would accept what arrived with this
 * secret: an HMAC-SHA256 of `<id>.<timestamp>.<body>` with the base64
 * after `whsec_`, among the signatures in the header.
 */
const standardVerifies = (request: Seen, secret: string) => {
  const id = request.headers["webhook-id"] ?? "";
  const timestamp = request.headers["webhook-timestamp"] ?? "";
  const expected = `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${timestamp}.`)
    .update(request.body)
    .digest("base64")}`;
  return signaturesIn(request.headers["webhook-signature"]).includes(expected);
};

/** Stripe's `t` and every `v1`, read as `stripe.webhooks` reads them. */
const stripeVerifies = (request: Seen, secret: string) => {
  const fields = (request.headers["stripe-signature"] ?? "")
    .split(",")
    .map((field) => field.split("="));
  const t = fields.find(([name]) => name === "t")?.[1] ?? "";
  const expected = createHmac("sha256", secret)
    .update(`${t}.`)
    .update(request.body)
    .digest("hex");
  return {
    t: Number(t),
    matches: fields.some(
      ([name, value]) => name === "v1" && value === expected,
    ),
  };
};

const unixSeconds = Effect.map(DateTime.now, (now) =>
  Math.floor(DateTime.toEpochMillis(now) / 1000),
);

const revealed = (
  api: Effect.Success<ReturnType<typeof Stack.client>>,
  environmentId: Parameters<typeof Stack.settled>[1],
) =>
  Effect.map(
    api.secrets.revealDestination({
      params: { environmentId, destination: app },
    }),
    (shown) => Redacted.value(shown.secret),
  );

test(
  "a delivery carries our signature, which verifies with the secret the API reveals, and its retry the same id",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/flaky`,
    }));
    const received = yield* post(
      "/stripe",
      new TextEncoder().encode('{"n":1}'),
    );
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    const detail = yield* settled(deliveryId);
    expect(detail.delivery.status).toBe("delivered");
    const secret = yield* revealed(api, environmentId);

    const [first, retry] = arrivalsOf(deliveryId);
    if (first === undefined || retry === undefined) {
      throw new Error("the delivery did not arrive twice");
    }
    for (const request of [first, retry]) {
      expect(request.headers["webhook-id"]).toBe(deliveryId);
      expect(signaturesIn(request.headers["webhook-signature"])).toHaveLength(
        1,
      );
      expect(standardVerifies(request, secret)).toBe(true);
    }
    // Signed as it is sent: the retries here are 20 ms apart, so in whole
    // seconds it may be the same moment. That each attempt is signed at
    // its own hand-out is the unit tests' (`adapters/sqlite`'s
    // `Signing.test.ts`, on a test clock).
    expect(Number(retry.headers["webhook-timestamp"])).toBeGreaterThanOrEqual(
      Number(first.headers["webhook-timestamp"]),
    );
  }),
  timeout,
);

test(
  "a replayed delivery is signed again, under the same id, at the time of the replay",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/until-fixed/signed-replay`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("failed");

    fixed.add("signed-replay");
    yield* api.deliveries.replay({ params: { environmentId, deliveryId } });
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");
    const secret = yield* revealed(api, environmentId);

    const arrivals = arrivalsOf(deliveryId);
    const first = arrivals[0];
    const replayed = arrivals.at(-1);
    if (first === undefined || replayed === undefined) {
      throw new Error("the delivery did not arrive");
    }
    expect(replayed.headers["x-durablehooks-attempt"]).toBe(
      String(attemptsUntilFailed + 1),
    );
    expect(replayed.headers["webhook-id"]).toBe(deliveryId);
    expect(standardVerifies(replayed, secret)).toBe(true);
    // Signed as it is sent: the retries here are 20 ms apart, so in whole
    // seconds it may be the same moment. That each attempt is signed at
    // its own hand-out is the unit tests' (`adapters/sqlite`'s
    // `Signing.test.ts`, on a test clock).
    expect(
      Number(replayed.headers["webhook-timestamp"]),
    ).toBeGreaterThanOrEqual(Number(first.headers["webhook-timestamp"]));
  }),
  { timeout: 120_000 },
);

test(
  "after a roll with an overlap, a delivery carries two signatures, and each secret verifies one",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/ok`,
    }));
    const old = yield* revealed(api, environmentId);
    const rolled = yield* api.secrets.rollDestination({
      params: { environmentId, destination: app },
      payload: { keepPreviousSeconds: 3_600 },
    });
    const current = Redacted.value(rolled.secret);

    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");

    const [arrived] = arrivalsOf(deliveryId);
    if (arrived === undefined) throw new Error("the delivery did not arrive");
    const [newer, older] = signaturesIn(arrived.headers["webhook-signature"]);
    expect([newer, older].every((entry) => entry !== undefined)).toBe(true);
    expect(standardVerifies(arrived, current)).toBe(true);
    expect(standardVerifies(arrived, old)).toBe(true);
    // Each verifies one of them: the current first.
    expect(
      standardVerifies(
        {
          ...arrived,
          headers: { ...arrived.headers, "webhook-signature": newer ?? "" },
        },
        current,
      ),
    ).toBe(true);
    expect(
      standardVerifies(
        {
          ...arrived,
          headers: { ...arrived.headers, "webhook-signature": older ?? "" },
        },
        old,
      ),
    ).toBe(true);
  }),
  timeout,
);

const stripeSecret = "whsec_stripe_endpoint_secret_for_deliver";
const githubSecret = "a-github-secret-for-deliver";

/**
 * Routing in which `stripe` verifies as Stripe, `report` as Stripe in
 * report mode and `github` as GitHub, each going to `app` at `path`.
 */
const verifyingTo = (path: string) => (base: string) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    sources: {
      stripe: { verify: "stripe" },
      report: { verify: { as: "stripe", mode: "report" } },
      github: { verify: "github" },
    },
    destinations: { app: { url: `${base}${path}` } },
    connections: ["stripe", "report", "github"].map((source) => ({
      source,
      destination: "app",
    })),
  });

const setSecret = (
  api: Effect.Success<ReturnType<typeof Stack.client>>,
  environmentId: Parameters<typeof Stack.settled>[1],
  source: string,
  secret: string,
) =>
  api.secrets.setSource({
    params: { environmentId, source: SourceName.make(source) },
    payload: { secret: Redacted.make(secret) },
  });

test(
  "a webhook verified as Stripe arrives with a Stripe signature made at each attempt, which Stripe's check accepts",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUpWith(
      verifyingTo("/flaky"),
    );
    yield* setSecret(api, environmentId, "stripe", stripeSecret);
    const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';
    // Signed two minutes ago: inside the tolerance, and stale by then.
    const signedAt = (yield* unixSeconds) - 120;
    const sent = `t=${signedAt},v1=${createHmac("sha256", stripeSecret)
      .update(`${signedAt}.${body}`)
      .digest("hex")}`;

    const received = yield* post("/stripe", new TextEncoder().encode(body), {
      "stripe-signature": sent,
    });
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");
    const ours = yield* revealed(api, environmentId);

    const arrivals = arrivalsOf(deliveryId);
    expect(arrivals).toHaveLength(2);
    // Made fresh: after the stale one sent, and each no earlier than the
    // last (20 ms apart here, so maybe the same second; each at its own
    // hand-out is the unit tests', on a test clock).
    let previous = signedAt + 1;
    for (const arrived of arrivals) {
      const stripe = stripeVerifies(arrived, stripeSecret);
      expect(stripe.matches).toBe(true);
      expect(stripe.t).toBeGreaterThanOrEqual(previous);
      previous = stripe.t;
      expect(arrived.headers["stripe-signature"]).not.toBe(sent);
      expect(arrived.headers["x-durablehooks-verified"]).toBe("true");
      expect(standardVerifies(arrived, ours)).toBe(true);
    }
  }),
  timeout,
);

test(
  "a webhook verified as GitHub arrives with its header as sent, and a report-mode one that failed as sent, marked failed",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUpWith(
      verifyingTo("/ok"),
    );
    yield* setSecret(api, environmentId, "github", githubSecret);
    yield* setSecret(api, environmentId, "report", stripeSecret);
    const body = '{"action":"opened"}';
    const github = `sha256=${createHmac("sha256", githubSecret).update(body).digest("hex")}`;
    const forged = `t=${yield* unixSeconds},v1=${"0".repeat(64)}`;

    const fromGithub = yield* post("/github", new TextEncoder().encode(body), {
      "x-hub-signature-256": github,
    });
    const fromReport = yield* post("/report", new TextEncoder().encode(body), {
      "stripe-signature": forged,
    });
    const [githubId] = fromGithub.deliveries;
    const [reportId] = fromReport.deliveries;
    if (githubId === undefined || reportId === undefined) {
      throw new Error("a delivery was not created");
    }
    yield* settled(githubId);
    yield* settled(reportId);
    const ours = yield* revealed(api, environmentId);

    const [githubArrived] = arrivalsOf(githubId);
    const [reportArrived] = arrivalsOf(reportId);
    if (githubArrived === undefined || reportArrived === undefined) {
      throw new Error("a delivery did not arrive");
    }
    expect(githubArrived.headers["x-hub-signature-256"]).toBe(github);
    expect(githubArrived.headers["x-durablehooks-verified"]).toBe("true");
    expect(reportArrived.headers["stripe-signature"]).toBe(forged);
    expect(reportArrived.headers["x-durablehooks-verified"]).toBe("false");
    for (const arrived of [githubArrived, reportArrived]) {
      expect(standardVerifies(arrived, ours)).toBe(true);
    }
  }),
  timeout,
);

test(
  "a sender's own webhook-signature that is not Standard Webhooks arrives byte for byte, with none of ours",
  Effect.gen(function* () {
    // A source with no `sources` at all: nothing set up.
    const { post, settled } = yield* setUp((base) => ({ app: `${base}/ok` }));
    const body = '{"event":"order.paid"}';
    const theirs = createHmac("sha256", "the sender's own secret")
      .update(body)
      .digest("hex");

    const received = yield* post("/stripe", new TextEncoder().encode(body), {
      "webhook-signature": theirs,
    });
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");

    const [arrived] = arrivalsOf(deliveryId);
    if (arrived === undefined) throw new Error("the delivery did not arrive");
    expect(arrived.headers["webhook-signature"]).toBe(theirs);
    expect(arrived.headers["webhook-id"]).toBeUndefined();
    expect(arrived.headers["webhook-timestamp"]).toBeUndefined();
  }),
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

/** An answer of the API as its JSON text, for what it must never carry. */
const rawText = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) => response.text),
    Effect.orDie,
  );

test(
  "a request's timeline: retried until it failed, replayed by whoever asked, then delivered, and an attempt read whole",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/answers/timeline`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    const requestId = RequestId.make(received.id);
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) throw new Error("no delivery was created");
    expect((yield* settled(deliveryId)).delivery.status).toBe("failed");

    fixed.add("timeline");
    yield* api.deliveries.replay({ params: { environmentId, deliveryId } });
    expect((yield* settled(deliveryId)).delivery.status).toBe("delivered");

    const timeline = yield* api.timeline.request({
      params: { environmentId, requestId },
    });
    expect(timeline.request.id).toBe(requestId);
    expect(timeline.request.source).toBe("stripe");
    expect(timeline.stages.map((stage) => [stage._tag, stage.state])).toEqual([
      ["Received", "done"],
      ["Verify", "idle"],
      ["Route", "done"],
      ["Deliver", "done"],
    ]);
    expect(timeline.stages[1]).toMatchObject({ why: "notVerified" });
    expect(timeline.stages[2]).toMatchObject({
      destinations: [{ deliveryId, destination: "app", by: "arrival" }],
    });
    expect(timeline.stages[3]).toMatchObject({
      delivered: 1,
      failed: 0,
      pending: 0,
    });

    const [lane] = timeline.lanes;
    expect(timeline.lanes).toHaveLength(1);
    expect(lane).toMatchObject({
      deliveryId,
      destination: "app",
      via: "dispatch",
      status: "delivered",
      attempts: attemptsUntilFailed + 1,
    });
    // Three attempts a retry's wait apart, the end of them, the replay
    // and who asked (sign-in is off: anyone), and the attempt it brought.
    expect(lane?.steps.map((step) => step._tag)).toEqual([
      "Attempt",
      "Waited",
      "Attempt",
      "Waited",
      "Attempt",
      "Ended",
      "Replayed",
      "Attempt",
    ]);
    const steps = lane?.steps ?? [];
    expect(
      steps.flatMap((step) =>
        step._tag === "Attempt" ? [[step.number, step.status]] : [],
      ),
    ).toEqual([
      [1, 500],
      [2, 500],
      [3, 500],
      [4, 200],
    ]);
    expect(
      steps.flatMap((step) => (step._tag === "Waited" ? [step.reason] : [])),
    ).toEqual(["retry", "retry"]);
    expect(steps[5]).toMatchObject({
      _tag: "Ended",
      reason: "attempts",
      attempts: attemptsUntilFailed,
    });
    expect(steps[6]).toMatchObject({ _tag: "Replayed", by: "anyone" });

    // The last attempt whole: what came back, and what we sent.
    const last = steps.at(-1);
    if (last?._tag !== "Attempt") throw new Error("no attempt last");
    const params = { environmentId, deliveryId, attemptId: last.attemptId };
    const detail = yield* api.timeline.attempt({ params });
    expect(detail.attempt.number).toBe(4);
    expect(detail.attempt.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });
    const answered =
      detail.attempt.outcome._tag === "Responded"
        ? (detail.attempt.outcome.headers?.headers ?? [])
        : [];
    expect(answered).toContainEqual({
      name: "x-answered-by",
      value: "destination-7",
    });
    expect(answered).toContainEqual({ name: "set-cookie", value: null });

    const secret = yield* revealed(api, environmentId);
    expect(detail.sent?.added).toContainEqual({
      _tag: "Shown",
      name: "x-durablehooks-delivery-id",
      value: deliveryId,
    });
    expect(detail.sent?.added).toContainEqual({
      _tag: "Signature",
      name: "webhook-signature",
      signers: [
        {
          _tag: "Ours",
          secrets: [{ lastFour: secret.slice(-4), standing: "current" }],
        },
      ],
    });
    expect(detail.sent?.forwarded).toEqual(
      expect.arrayContaining(["content-type", "stripe-signature"]),
    );
    // Each attempt kept what it was sent with.
    for (const step of steps) {
      if (step._tag !== "Attempt") continue;
      const each = yield* api.timeline.attempt({
        params: { environmentId, deliveryId, attemptId: step.attemptId },
      });
      expect(each.sent).not.toBeNull();
    }

    // Never a signature's value, nor the cookie's, in either answer.
    const texts = [
      yield* rawText(
        `${apiUrl}/v1/environments/${environmentId}/requests/${requestId}/timeline`,
      ),
      yield* rawText(
        `${apiUrl}/v1/environments/${environmentId}/deliveries/${deliveryId}/attempts/${last.attemptId}`,
      ),
    ];
    const signatures = arrivalsOf(deliveryId).flatMap((request) =>
      signaturesIn(request.headers["webhook-signature"]),
    );
    expect(signatures).toHaveLength(attemptsUntilFailed + 1);
    for (const text of texts) {
      for (const signature of signatures) {
        expect(text).not.toContain(signature.slice("v1,".length));
      }
      expect(text).not.toContain("a-session-the-destination-keeps");
    }
  }),
  { timeout: 120_000 },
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
    yield* arrived(deliveryId);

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

test(
  "a failing destination opens an issue, its failures count in it, and a success resolves it",
  Effect.gen(function* () {
    const key = `issue-${crypto.randomUUID()}`;
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/until-fixed/${key}`,
      fine: `${base}/ok`,
    }));
    const body = new TextEncoder().encode("{}");
    const issuesOf = (state?: "open" | "resolved" | "live") =>
      api.issues.list({
        params: { environmentId },
        query: state === undefined ? {} : { state },
      });

    // Two webhooks, each tried until it fails: six attempts, two deliveries.
    const first = yield* post("/stripe", body);
    const second = yield* post("/stripe", body);
    const failing = [first, second].map((received) => received.deliveries[0]!);
    for (const deliveryId of [...first.deliveries, ...second.deliveries]) {
      yield* settled(deliveryId);
    }

    const opened = yield* issuesOf("open");
    expect(opened.items).toHaveLength(1);
    const [issue] = opened.items;
    expect(issue).toMatchObject({
      destination: "app",
      kind: "500",
      state: "open",
      attemptsFailed: attemptsUntilFailed * 2,
      deliveriesAffected: 2,
      acknowledged: null,
      resolved: null,
      last: { failure: { _tag: "Responded", status: 500 } },
    });
    expect(failing).toContain(issue!.last.deliveryId);
    expect(opened.live).toEqual({ count: 1, more: false });

    // It answers again: the next delivery that succeeds resolves it.
    fixed.add(key);
    yield* api.deliveries.replay({
      params: { environmentId, deliveryId: failing[0]! },
    });
    yield* settled(failing[0]!);

    const resolved = yield* api.issues.get({
      params: { environmentId, issueId: issue!.id },
    });
    expect(resolved.state).toBe("resolved");
    expect(resolved.resolved).toMatchObject({
      _tag: "Delivered",
      deliveryId: failing[0],
    });
    expect((yield* issuesOf("live")).items).toEqual([]);
    expect((yield* issuesOf("resolved")).items.map((each) => each.id)).toEqual([
      issue!.id,
    ]);
  }),
  { timeout: 120_000 },
);

test(
  "an issue is acknowledged and resolved by hand, and one that is not there is 404",
  Effect.gen(function* () {
    const { api, environmentId, post, settled } = yield* setUp((base) => ({
      app: `${base}/broken`,
    }));
    const received = yield* post("/stripe", new TextEncoder().encode("{}"));
    yield* settled(received.deliveries[0]!);
    const [issue] = (yield* api.issues.list({
      params: { environmentId },
      query: {},
    })).items;
    if (issue === undefined) throw new Error("no issue was opened");
    const issueId = issue.id;

    const acknowledged = yield* api.issues.acknowledge({
      params: { environmentId, issueId },
    });
    const resolved = yield* api.issues.resolve({
      params: { environmentId, issueId },
    });
    // Past that, each answers it as it is.
    const again = yield* api.issues.acknowledge({
      params: { environmentId, issueId },
    });
    const missing = yield* api.issues
      .get({
        params: {
          environmentId,
          issueId: IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        },
      })
      .pipe(Effect.flip);

    expect(acknowledged.state).toBe("acknowledged");
    // Sign-in is off: whoever asked is `anyone`.
    expect(acknowledged.acknowledged?.by).toBe("anyone");
    expect(resolved.state).toBe("resolved");
    expect(resolved.resolved).toMatchObject({ _tag: "ByHand", by: "anyone" });
    expect(resolved.acknowledged?.by).toBe("anyone");
    expect(again).toEqual(resolved);
    expect(missing).toMatchObject({ _tag: "IssueNotFound" });
    expect(
      (yield* api.issues.list({
        params: { environmentId },
        query: { state: "live" },
      })).live,
    ).toEqual({ count: 0, more: false });
  }),
  timeout,
);
