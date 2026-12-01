/**
 * An environment's milestones, decided once each for good: the first
 * webhook and the first delivery delivered are told once; an environment
 * whose first came in an earlier instance says nothing, and remembers so;
 * a call whose earlier one is this instance's own decides nothing, so a
 * first still on its way is not lost; a read that fails is asked again;
 * the key is written before the notice is sent, and one that could not be
 * is written, and the notice sent, by the next call;
 * a test event and a held webhook ask nothing; a check again asks of the
 * oldest it released, and tells it as of when it was released;
 * and only a delivered delivery asks anything at all.
 */
import { describe, expect } from "bun:test";
import type { CheckedAgain } from "@durablehooks/delivery/application/CheckedAgain";
import { Received } from "@durablehooks/delivery/application/Requests";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Notices } from "@durablehooks/notices/application/Notices";
import {
  FirstDelivery,
  FirstRequest,
  type Notice,
} from "@durablehooks/notices/domain/Notice";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import * as Milestones from "../src/Milestones.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const startedAt = DateTime.makeUnsafe("2026-11-30T12:00:00Z");
const before = DateTime.makeUnsafe("2026-11-30T11:00:00Z");
const later = DateTime.makeUnsafe("2026-11-30T12:00:05Z");

const received = (
  n: number,
  source = "stripe",
  extra: {
    readonly verification?: Verification;
    readonly test?: boolean;
  } = {},
) =>
  new Received({
    request: new ReceivedRequestSummary({
      id: RequestId.make(`req_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`),
      environmentId,
      receivedAt: later,
      method: "POST",
      path: `/${source}`,
      query: "",
      source,
      contentType: "application/json",
      bodySize: 2,
      ...extra,
    }),
    deliveries: [],
  });

/** A signature that failed under `enforce`: the webhook is held. */
const held = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {},
});

const checked = (
  n: number,
  outcome: CheckedAgain["outcome"],
  source = "stripe",
): CheckedAgain => ({
  requestId: RequestId.make(`req_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`),
  source,
  outcome,
  verification: null,
  deliveries: [],
});

const pending = Delivery.create({
  id: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  environmentId,
  requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1T1"),
  source: "stripe",
  target: {
    destination: "billing",
    url: "http://localhost:3000/webhooks",
    timeoutSeconds: 30,
    via: "listen",
  },
  at: startedAt,
});

const delivered = new Delivery({
  ...pending,
  status: "delivered",
  completedAt: later,
  dueAt: null,
  attemptCount: 1,
  lastOutcome: "Responded",
  lastDurationMillis: 42,
  responseStatus: 200,
});

type Standing = Milestones.Standing;

/**
 * Milestones over a storage, rows that answer `standing`, and a queue,
 * with what each was asked kept for the test.
 */
const setUp = (
  options: {
    readonly storage?: Map<string, unknown>;
    readonly standing?: () => Effect.Effect<Standing, PersistenceError>;
    /** Whether writing to storage fails, asked at each write. */
    readonly putFails?: () => boolean;
  } = {},
) => {
  const storage = options.storage ?? new Map<string, unknown>();
  const sent: Array<Notice> = [];
  const asked = { storage: 0, rows: 0 };
  /** What the rows were asked of, in order. */
  const of: Array<string> = [];
  const standing =
    options.standing ?? (() => Effect.succeed<Standing>({ first: true }));
  const read = (id: string) =>
    Effect.suspend(() => {
      asked.rows++;
      of.push(id);
      return standing();
    });
  const milestones = Milestones.make({
    storage: {
      get: (key) =>
        Effect.sync(() => {
          asked.storage++;
          return storage.get(key);
        }),
      put: (key, value) =>
        options.putFails?.() === true
          ? Effect.fail(new Error("storage is down"))
          : Effect.sync(() => void storage.set(key, value)),
    },
    startedAt,
    ofRequest: read,
    ofDelivery: read,
    notices: Notices.of({
      send: (notice) => Effect.sync(() => void sent.push(notice)),
    }),
  });
  return { milestones, storage, sent, asked, of };
};

describe("Milestones", () => {
  it.effect("the first webhook is told once, and then asks nothing", () =>
    Effect.gen(function* () {
      const { milestones, storage, sent, asked } = setUp();

      yield* milestones.received(received(1));
      yield* milestones.received(received(2));

      expect(sent).toEqual([
        new FirstRequest({ environmentId, source: "stripe", at: later }),
      ]);
      expect(storage.get(Milestones.firstRequestKey)).toBe(true);
      expect(asked).toEqual({ storage: 1, rows: 1 });
    }),
  );

  it.effect(
    "a test event and a held webhook ask nothing, and the next webhook taken is told",
    () =>
      Effect.gen(function* () {
        const { milestones, sent, asked } = setUp();

        yield* milestones.received(received(1, "stripe", { test: true }));
        yield* milestones.received(
          received(2, "stripe", { verification: held }),
        );
        expect(asked).toEqual({ storage: 0, rows: 0 });

        yield* milestones.received(received(3, "github"));
        expect(sent).toEqual([
          new FirstRequest({ environmentId, source: "github", at: later }),
        ]);
      }),
  );

  it.effect(
    "a check again asks of the oldest it released, told as of when it was released",
    () =>
      Effect.gen(function* () {
        const { milestones, sent, of } = setUp();
        const releasedAt = DateTime.makeUnsafe("2026-11-30T12:30:00Z");

        // Nothing released: nothing asked.
        yield* milestones.released(
          environmentId,
          [checked(1, "held"), checked(2, "notHeld")],
          releasedAt,
        );
        expect(of).toEqual([]);

        yield* milestones.released(
          environmentId,
          [
            checked(5, "released", "github"),
            checked(4, "held"),
            checked(3, "released", "stripe"),
          ],
          releasedAt,
        );
        expect(of).toEqual(["req_01JDK3V8Q2Z5X7W9B4N6M0R1T3"]);
        expect(sent).toEqual([
          new FirstRequest({ environmentId, source: "stripe", at: releasedAt }),
        ]);
      }),
  );

  it.effect("an instance after the one that decided reads only the key", () =>
    Effect.gen(function* () {
      const storage = new Map<string, unknown>([
        [Milestones.firstRequestKey, true],
      ]);
      const { milestones, sent, asked } = setUp({ storage });

      yield* milestones.received(received(3));
      yield* milestones.received(received(4));

      expect(sent).toEqual([]);
      expect(asked).toEqual({ storage: 1, rows: 0 });
    }),
  );

  it.effect(
    "an environment whose first came before this instance says nothing, and remembers",
    () =>
      Effect.gen(function* () {
        const { milestones, storage, sent, asked } = setUp({
          standing: () => Effect.succeed({ first: false, earlierAt: before }),
        });

        yield* milestones.received(received(2));
        yield* milestones.received(received(3));

        expect(sent).toEqual([]);
        expect(storage.get(Milestones.firstRequestKey)).toBe(true);
        expect(asked).toEqual({ storage: 1, rows: 1 });
      }),
  );

  it.effect(
    "a call whose earlier one is this instance's own decides nothing, so the first, still on its way, is told",
    () =>
      Effect.gen(function* () {
        let first = false;
        const { milestones, storage, sent } = setUp({
          standing: () =>
            Effect.succeed<Standing>(
              first ? { first: true } : { first: false, earlierAt: later },
            ),
        });

        // The second webhook's call gets here before the first's.
        yield* milestones.received(received(2));
        expect(storage.has(Milestones.firstRequestKey)).toBe(false);
        first = true;
        yield* milestones.received(received(1));

        expect(sent.map((notice) => notice._tag)).toEqual(["FirstRequest"]);
      }),
  );

  it.effect("two calls at once tell the first once", () =>
    Effect.gen(function* () {
      const { milestones, sent } = setUp({
        standing: () =>
          Effect.yieldNow.pipe(Effect.as<Standing>({ first: true })),
      });

      yield* Effect.all(
        [milestones.received(received(1)), milestones.received(received(1))],
        { concurrency: "unbounded" },
      );

      expect(sent.length).toBe(1);
    }),
  );

  it.effect(
    "a read that fails is logged, and asked again by the next call",
    () =>
      Effect.gen(function* () {
        let broken = true;
        const { milestones, sent, asked } = setUp({
          standing: () =>
            broken
              ? Effect.fail(
                  new PersistenceError({ operation: "Firsts", cause: "down" }),
                )
              : Effect.succeed<Standing>({ first: true }),
        });

        yield* milestones.received(received(1));
        broken = false;
        yield* milestones.received(received(1));

        expect(sent.length).toBe(1);
        expect(asked).toEqual({ storage: 1, rows: 2 });
      }),
  );

  it.effect(
    "the key is written before the notice is sent; one that cannot be sends nothing, and the next call writes it and sends",
    () =>
      Effect.gen(function* () {
        let putFails = true;
        const { milestones, storage, sent } = setUp({
          putFails: () => putFails,
          // The first webhook is the first; the next, from another
          // source, comes after it, in this instance.
          standing: () =>
            Effect.succeed<Standing>(
              putFails ? { first: true } : { first: false, earlierAt: later },
            ),
        });

        yield* milestones.received(received(1));
        expect(sent).toEqual([]);
        expect(storage.has(Milestones.firstRequestKey)).toBe(false);

        putFails = false;
        // The next webhook is not the first; the first's notice is owed,
        // and it is that one that is sent.
        yield* milestones.received(received(2, "github"));
        expect(storage.get(Milestones.firstRequestKey)).toBe(true);
        expect(sent).toEqual([
          new FirstRequest({ environmentId, source: "stripe", at: later }),
        ]);
        yield* milestones.received(received(3, "github"));
        expect(sent.length).toBe(1);
      }),
  );

  it.effect(
    "the first delivery delivered is told with who sent it; other attempts ask nothing",
    () =>
      Effect.gen(function* () {
        const { milestones, storage, sent, asked } = setUp();

        yield* milestones.attempted(pending);
        expect(asked).toEqual({ storage: 0, rows: 0 });

        yield* milestones.attempted(delivered);
        yield* milestones.attempted(delivered);

        expect(sent).toEqual([
          new FirstDelivery({ environmentId, via: "listen", at: later }),
        ]);
        expect(storage.get(Milestones.firstDeliveryKey)).toBe(true);
        expect(storage.has(Milestones.firstRequestKey)).toBe(false);
      }),
  );
});
