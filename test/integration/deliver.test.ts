/**
 * Delivery, end to end, on the stack run locally: routing is applied through
 * the API, a webhook goes in through ingest, crosses the queue, is sent by
 * the dispatcher to a real HTTP server in this process, and the attempt is
 * read back through the API. A failed attempt is retried, on waits of a
 * second set for these tests, through the object's alarm and the queue.
 * A delivery or a request replayed through the API is sent again the same
 * way, and a destination given a new URL reaches a delivery waiting for
 * its retry. A source routed to more destinations, or a bulk replay of more
 * deliveries, than one statement of the object's SQLite can store is
 * stored whole: only workerd has that limit, so only this layer shows it.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Effect, Schedule, Schema } from "effect";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";
// Two retries a second apart, so a failing destination is tried three
// times and fails in seconds, not a day.
Stack.setting("DURABLEHOOKS_RETRY_SECONDS", "1,1");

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
/** The keys of `/until-fixed/<key>` that now answer 200. */
const fixed = new Set<string>();
/** Lets `/held` answer: until then it keeps the attempt waiting. */
let release: () => void = () => {};
const held = new Promise<void>((resolve) => {
  release = resolve;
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
      // Fails until the test says it is fixed.
      if (url.pathname.startsWith("/until-fixed/")) {
        const key = url.pathname.slice("/until-fixed/".length);
        return fixed.has(key)
          ? new Response("fixed")
          : new Response("still broken", { status: 500 });
      }
      // Fails, once the test lets it answer.
      if (url.pathname === "/held") {
        await held;
        return new Response("moved away", { status: 503 });
      }
      // Fails each delivery's first attempt, and answers every other.
      if (url.pathname === "/flaky") {
        const id = request.headers.get("x-durablehooks-delivery-id") ?? "";
        if (!refusedOnce.has(id)) {
          refusedOnce.add(id);
          return new Response("try again", { status: 503 });
        }
      }
      return new Response("thanks");
    },
  });
});

afterAllBun(() => destination.stop(true));

/** A destination's URL, or its URL and who sends to it. */
type DestinationSpec =
  string | { readonly url: string; readonly via: "listen" };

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
) =>
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* Stack.newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    yield* api.routing.apply({
      params: { environmentId },
      payload: routingTo(destinations(`http://localhost:${destination.port}`)),
    });

    const post = (path: string, body: Uint8Array) =>
      Stack.post(ingestUrl, environmentId, path, { body });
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
    expect(arrived[0]?.headers["stripe-signature"]).toBe("t=1,v1=abc");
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
      { pending: 0, delivered: 0, failed: 0 },
      { pending: 0, delivered: 1, failed: 1 },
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
      },
      {
        source: "stripe",
        received: 1,
        held: 0,
        delivered: 1,
        failed: 1,
        retried: 2,
      },
    ]);
    expect(hour.destinations).toEqual([
      { destination: "crm", delivered: 0, failed: 1, retried: 2 },
      { destination: "app", delivered: 1, failed: 0, retried: 0 },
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

/**
 * `count` destinations, `d0` to `d<count - 1>`, each at `url`. A Durable
 * Object's SQLite binds at most 100 values a statement, and a delivery's
 * row alone is 19: these are more than one statement can store.
 */
const many = (count: number, url: string) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`d${index}`, url]),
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
    // Port 1 is reserved and nothing listens on it, so each fails fast.
    // Twenty webhooks to five destinations each: each stored in one
    // statement, so the replay is the first write of a hundred at once.
    const { api, environmentId, post, settled } = yield* setUp(() =>
      many(5, "http://localhost:1/nothing"),
    );
    const received = yield* Effect.forEach(
      Array.from({ length: 20 }),
      () => post("/stripe", new TextEncoder().encode("{}")),
      { concurrency: 5 },
    );
    const all = received.flatMap((each) => each.deliveries);
    expect(all).toHaveLength(100);
    const failed = yield* Effect.forEach(all, settled, { concurrency: 10 });
    expect(failed.every((detail) => detail.delivery.status === "failed")).toBe(
      true,
    );

    const batch = yield* api.deliveries.replayMatching({
      params: { environmentId },
      payload: { status: "failed" },
    });

    expect([...batch.replayed].sort()).toEqual([...all].sort());
    expect(batch.next).toBeNull();
  }),
  { timeout: 120_000 },
);
