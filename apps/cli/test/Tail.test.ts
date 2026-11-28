import { describe, expect, test } from "bun:test";
import { RequestListItem } from "@durablehooks/delivery/application/RequestPage";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Effect, Schema } from "effect";
import * as Tail from "../src/Tail.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const at = (second: number) =>
  DateTime.makeUnsafe(`2026-11-28T12:00:${String(second).padStart(2, "0")}Z`);

/** Identifiers that sort in the order of `n`. */
const requestId = (n: number) =>
  RequestId.make(`req_01JDK3V8Q2Z5X7W9B4N6M0R1${String(n).padStart(2, "0")}`);
const deliveryId = (n: number) =>
  DeliveryId.make(`dlv_01JDK3V8Q2Z5X7W9B4N6M0R1${String(n).padStart(2, "0")}`);

const request = (n: number) =>
  new ReceivedRequestSummary({
    id: requestId(n),
    environmentId,
    receivedAt: at(n),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    contentType: "application/json",
    bodySize: 2,
  });

const delivery = (
  n: number,
  status: Delivery["status"],
  completedSecond?: number,
) =>
  new Delivery({
    id: deliveryId(n),
    environmentId,
    requestId: requestId(n),
    source: "stripe",
    destination: "app",
    url: "http://localhost:3000/hooks/app",
    timeoutSeconds: 30,
    status,
    createdAt: at(n),
    completedAt: status === "pending" ? null : at(completedSecond ?? n),
    readyAt: at(n),
    attemptCount: status === "pending" ? 0 : 1,
    retries: 0,
    lastOutcome: status === "delivered" ? "Responded" : null,
    lastDurationMillis: status === "delivered" ? 12 : null,
    responseStatus: status === "delivered" ? 200 : null,
    dueAt: status === "pending" ? at(n) : null,
    claimedUntil: null,
  });

/** Delivery `n` waiting for a retry, after `attempts` attempts. */
const retrying = (n: number, attempts: number) =>
  new Delivery({
    ...delivery(n, "pending"),
    attemptCount: attempts,
    retries: attempts,
    lastOutcome: "Responded",
    responseStatus: 503,
    readyAt: at(n + 30),
    dueAt: at(n + 30),
  });

const shown = (events: ReadonlyArray<Tail.TailEvent>) =>
  events.map((event) => {
    switch (event._tag) {
      case "Received":
        return `received ${event.request.id}`;
      case "Retrying":
        return `retrying ${event.delivery.id} after ${event.delivery.attemptCount}`;
      case "Settled":
        return `${event.delivery.status} ${event.delivery.id}`;
    }
  });

describe("Tail.start", () => {
  test("starts after the newest of each, and waits for nothing", () => {
    expect(
      Tail.start([request(3), request(2)], [delivery(3, "pending")]),
    ).toEqual({
      lastRequest: requestId(3),
      lastDelivery: deliveryId(3),
      pending: [],
    });
  });

  test("in an empty environment, everything that comes is new", () => {
    expect(Tail.start([], [])).toEqual({
      lastRequest: null,
      lastDelivery: null,
      pending: [],
    });
  });
});

describe("Tail.newer", () => {
  test("keeps what comes after the mark, and knows it reached it", () => {
    const page = [request(5), request(4), request(3)];
    const { fresh, reachedMark } = Tail.newer(page, requestId(3));
    expect(fresh.map((r) => r.id)).toEqual([requestId(5), requestId(4)]);
    expect(reachedMark).toBe(true);
  });

  test("a page of only new items may have more behind it", () => {
    expect(Tail.newer([request(5), request(4)], requestId(3)).reachedMark).toBe(
      false,
    );
  });

  test("with no mark, every item is new", () => {
    const { fresh, reachedMark } = Tail.newer([request(1)], null);
    expect(fresh).toHaveLength(1);
    expect(reachedMark).toBe(false);
  });
});

describe("Tail.observe", () => {
  const empty = Tail.start([], []);

  test("shows new requests oldest first, and moves past them", () => {
    const { seen, events } = Tail.observe(empty, [request(2), request(1)], []);
    expect(shown(events)).toEqual([
      `received ${requestId(1)}`,
      `received ${requestId(2)}`,
    ]);
    expect(seen.lastRequest).toBe(requestId(2));
    // The same page again shows nothing.
    expect(Tail.observe(seen, [request(2), request(1)], []).events).toEqual([]);
  });

  test("a list's item is shown as the request alone, and can be printed", () => {
    // What the API lists: the request, and where its deliveries stood.
    const listed = new RequestListItem({
      ...request(4),
      deliveries: { pending: 1, delivered: 0, failed: 0 },
    });
    const { events } = Tail.observe(Tail.start([], []), [listed], []);

    const [printed] = events.map((event) =>
      Schema.encodeSync(Schema.toCodecJson(Tail.TailEvent))(event),
    );
    expect(printed).toMatchObject({
      _tag: "Received",
      request: { id: requestId(4), path: "/stripe" },
    });
    expect(printed).not.toHaveProperty("request.deliveries");
  });

  test("shows nothing from before it started", () => {
    const seen = Tail.start([request(5)], [delivery(5, "pending")]);
    const { events } = Tail.observe(
      seen,
      [request(5), request(4)],
      [delivery(5, "delivered"), delivery(4, "failed")],
    );
    expect(events).toEqual([]);
  });

  test("a delivery seen pending is shown once it settles, and only then", () => {
    const first = Tail.observe(empty, [request(1)], [delivery(1, "pending")]);
    expect(shown(first.events)).toEqual([`received ${requestId(1)}`]);
    expect(first.seen.pending).toEqual([
      { id: deliveryId(1), attemptCount: 0 },
    ]);
    expect(first.seen.lastDelivery).toBe(deliveryId(1));

    // Still pending: nothing to show, still waiting.
    const second = Tail.observe(first.seen, [], [delivery(1, "pending")]);
    expect(second.events).toEqual([]);
    expect(second.seen.pending).toEqual([
      { id: deliveryId(1), attemptCount: 0 },
    ]);

    const third = Tail.observe(second.seen, [], [delivery(1, "delivered")]);
    expect(shown(third.events)).toEqual([`delivered ${deliveryId(1)}`]);
    expect(third.seen.pending).toEqual([]);

    // Seen again, it is not shown again.
    expect(
      Tail.observe(third.seen, [], [delivery(1, "delivered")]).events,
    ).toEqual([]);
  });

  test("a delivery already settled when first seen is shown at once", () => {
    const { seen, events } = Tail.observe(
      empty,
      [request(1)],
      [delivery(1, "failed")],
    );
    expect(shown(events)).toEqual([
      `received ${requestId(1)}`,
      `failed ${deliveryId(1)}`,
    ]);
    expect(seen.pending).toEqual([]);
  });

  test("outcomes are shown in the order they came", () => {
    const { events } = Tail.observe(
      empty,
      [],
      [delivery(1, "delivered", 30), delivery(2, "failed", 10)],
    );
    expect(shown(events)).toEqual([
      `failed ${deliveryId(2)}`,
      `delivered ${deliveryId(1)}`,
    ]);
  });

  test("a delivery from before it started is not followed", () => {
    const seen = Tail.start([], [delivery(3, "pending")]);
    const { seen: after, events } = Tail.observe(
      seen,
      [],
      [delivery(3, "pending"), delivery(4, "pending")],
    );
    expect(events).toEqual([]);
    expect(after.pending).toEqual([{ id: deliveryId(4), attemptCount: 0 }]);
    expect(after.lastDelivery).toBe(deliveryId(4));
  });

  test("each failed attempt a watched delivery has is shown, until it settles", () => {
    const first = Tail.observe(empty, [request(1)], [delivery(1, "pending")]);
    const once = Tail.observe(first.seen, [], [retrying(1, 1)]);
    expect(shown(once.events)).toEqual([`retrying ${deliveryId(1)} after 1`]);
    expect(once.seen.pending).toEqual([{ id: deliveryId(1), attemptCount: 1 }]);

    // Looked at again while it waits: nothing new.
    expect(Tail.observe(once.seen, [], [retrying(1, 1)]).events).toEqual([]);

    // Two attempts failed between two looks: one line, with both counted.
    const twice = Tail.observe(once.seen, [], [retrying(1, 3)]);
    expect(shown(twice.events)).toEqual([`retrying ${deliveryId(1)} after 3`]);

    const failed = Tail.observe(twice.seen, [], [delivery(1, "failed")]);
    expect(shown(failed.events)).toEqual([`failed ${deliveryId(1)}`]);
    expect(failed.seen.pending).toEqual([]);
  });

  test("a delivery first seen already retrying is shown retrying, after its request", () => {
    const { events } = Tail.observe(empty, [request(1)], [retrying(1, 1)]);
    expect(shown(events)).toEqual([
      `received ${requestId(1)}`,
      `retrying ${deliveryId(1)} after 1`,
    ]);
  });

  test("a retrying event can be printed, and read back", () => {
    const { events } = Tail.observe(empty, [], [retrying(1, 2)]);
    const codec = Schema.toCodecJson(Tail.TailEvent);
    const printed = events.map((event) => Schema.encodeSync(codec)(event));
    expect(printed).toMatchObject([
      {
        _tag: "Retrying",
        delivery: {
          id: deliveryId(1),
          status: "pending",
          attemptCount: 2,
          responseStatus: 503,
        },
      },
    ]);
    expect(
      printed.map((each) => Schema.decodeUnknownSync(codec)(each)),
    ).toEqual([...events]);
  });
});

describe("Tail.toFollow", () => {
  const waiting = (count: number): Tail.Seen => ({
    lastRequest: null,
    lastDelivery: null,
    pending: Array.from({ length: count }, (_, n) => ({
      id: deliveryId(n + 1),
      attemptCount: 0,
    })),
  });

  test("asks about at most a few each look, and the rest the next", () => {
    const first = Tail.toFollow(waiting(10));
    expect(first.ask).toEqual(
      Array.from({ length: Tail.followPerLook }, (_, n) => deliveryId(n + 1)),
    );
    const second = Tail.toFollow(first.seen);
    expect(second.ask).toEqual([
      deliveryId(9),
      deliveryId(10),
      ...Array.from({ length: Tail.followPerLook - 2 }, (_, n) =>
        deliveryId(n + 1),
      ),
    ]);
  });

  test("asks about all of them when there are few", () => {
    const { ask, seen } = Tail.toFollow(waiting(3));
    expect(ask).toEqual([deliveryId(1), deliveryId(2), deliveryId(3)]);
    expect(seen.pending.map((watched) => watched.id)).toEqual([...ask]);
  });

  test("a delivery still pending keeps its place; a settled one goes", () => {
    const { seen } = Tail.toFollow(waiting(3));
    const after = Tail.observe(
      seen,
      [],
      [delivery(2, "delivered"), delivery(1, "pending")],
    );
    expect(after.seen.pending).toEqual([
      { id: deliveryId(1), attemptCount: 0 },
      { id: deliveryId(3), attemptCount: 0 },
    ]);
  });
});

describe("Tail.observe follows at most maxFollowed", () => {
  test("past the limit, lets go of those waiting longest", () => {
    const idAt = (n: number) =>
      DeliveryId.make(`dlv_01JDK3V8Q2Z5X7W9B4N6M${String(n).padStart(5, "0")}`);
    const count = Tail.maxFollowed + 2;
    const many = Array.from(
      { length: count },
      (_, n) => new Delivery({ ...delivery(1, "pending"), id: idAt(n) }),
    );
    const { seen } = Tail.observe(Tail.start([], []), [], many);
    const followed = seen.pending.map((watched) => watched.id);
    expect(followed).toHaveLength(Tail.maxFollowed);
    expect(followed).not.toContain(idAt(0));
    expect(followed).not.toContain(idAt(1));
    expect(followed).toContain(idAt(2));
    expect(followed).toContain(idAt(count - 1));
  });
});

describe("Tail.newerThan", () => {
  /** Pages of a newest-first list, two at a time, as the API gives them. */
  const pages = (ids: ReadonlyArray<number>) => {
    const asked: Array<string | undefined> = [];
    const page = (before: RequestId | undefined) =>
      Effect.sync(() => {
        asked.push(before);
        const start =
          before === undefined
            ? 0
            : ids.findIndex((n) => requestId(n) === before) + 1;
        const items = ids.slice(start, start + 2).map(request);
        const last = items.at(-1);
        return {
          items,
          next: start + 2 < ids.length && last !== undefined ? last.id : null,
        };
      });
    return { asked, page };
  };

  test("reads pages until one reaches the mark", () => {
    const { asked, page } = pages([9, 8, 7, 6, 5, 4]);
    const found = Effect.runSync(Tail.newerThan(page, requestId(6)));
    expect(found.map((item) => item.id)).toEqual([
      requestId(9),
      requestId(8),
      requestId(7),
    ]);
    expect(asked).toEqual([undefined, requestId(8)]);
  });

  test("with no mark, reads to the last page", () => {
    const { asked, page } = pages([3, 2, 1]);
    const found = Effect.runSync(Tail.newerThan(page, null));
    expect(found).toHaveLength(3);
    expect(asked).toEqual([undefined, requestId(2)]);
  });
});
