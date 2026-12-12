/**
 * Whether a request or a delivery is an environment's first, on real
 * SQLite, through the use cases that store them: the first request stored
 * is, every later one is not, whatever order they are asked in; a test
 * event and a held webhook neither are nor hold the place of one, and a
 * held webhook released by a check again counts from then on; the first
 * delivery to be delivered is, which need not be the first made, and one
 * pending, failed or unknown never is.
 */
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Requests } from "@durablehooks/delivery/application/Requests";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import * as DeliveryId from "@durablehooks/delivery/domain/DeliveryId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import * as Firsts from "../src/Firsts.ts";
import { receiveInput, testLayerWith } from "./support.ts";

/** No retries: a failed attempt fails its delivery. */
const TestLayer = testLayerWith([]);

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;

const responded = (status: number) =>
  new Responded({
    status,
    contentType: "text/plain",
    bodyExcerpt: new TextEncoder().encode("ok"),
  });

const receive = Effect.gen(function* () {
  const requests = yield* Requests;
  return yield* requests.receive(receiveInput({ targets: [billing] }));
});

/** A webhook whose signature failed under `enforce`: stored and held. */
const held = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {
    steps: [],
    verdict: { _tag: "Failed", reason: { _tag: "NoMatch" } },
  },
});

const receiveHeld = Effect.gen(function* () {
  const requests = yield* Requests;
  return yield* requests.receive(
    receiveInput({ targets: [billing], verification: held }),
  );
});

const receiveTest = Effect.gen(function* () {
  const requests = yield* Requests;
  return yield* requests.receive(
    receiveInput({ targets: [billing], test: true }),
  );
});

const nothingSaid = { first: false, earlierAt: null };

/** Claims a delivery and reports an attempt, as the dispatcher does. */
const attempt = (deliveryId: DeliveryId.DeliveryId, outcome: AttemptOutcome) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: job.claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 42,
          outcome,
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

const deliveryOf = (received: Effect.Success<typeof receive>) => {
  const [id] = received.deliveries;
  if (id === undefined) {
    throw new Error("no delivery was created");
  }
  return id;
};

const at = (millis: number) => DateTime.makeUnsafe(millis);

describe("Firsts", () => {
  it.effect(
    "the first request stored is the first; a later one is told when one came before it",
    () =>
      Effect.gen(function* () {
        const start = DateTime.toEpochMillis(yield* DateTime.now);
        const first = yield* receive;
        // Two in the same millisecond still sort in the order they were made.
        const second = yield* receive;
        yield* TestClock.adjust("1 minute");
        const third = yield* receive;

        // Asked after all three were stored, as interleaved calls would.
        expect(yield* Firsts.ofRequest(third.request.id)).toEqual({
          first: false,
          earlierAt: at(start),
        });
        expect(yield* Firsts.ofRequest(second.request.id)).toEqual({
          first: false,
          earlierAt: at(start),
        });
        expect(yield* Firsts.ofRequest(first.request.id)).toEqual({
          first: true,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a test event and a held webhook are not the first, nor hold the place of one",
    () =>
      Effect.gen(function* () {
        const test = yield* receiveTest;
        const heldBack = yield* receiveHeld;
        yield* TestClock.adjust("1 minute");
        const taken = yield* receive;

        expect(heldBack.request.held).toBe(true);
        expect(yield* Firsts.ofRequest(test.request.id)).toEqual(nothingSaid);
        expect(yield* Firsts.ofRequest(heldBack.request.id)).toEqual(
          nothingSaid,
        );
        expect(yield* Firsts.ofRequest(taken.request.id)).toEqual({
          first: true,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a held webhook released by a check again counts from then on, in its place",
    () =>
      Effect.gen(function* () {
        const start = DateTime.toEpochMillis(yield* DateTime.now);
        const heldBack = yield* receiveHeld;
        yield* TestClock.adjust("1 minute");
        const taken = yield* receive;
        expect(yield* Firsts.ofRequest(taken.request.id)).toEqual({
          first: true,
        });

        const rechecks = yield* Rechecks;
        const checked = yield* rechecks.checkAgain(heldBack.request.id, () =>
          Effect.succeed({ verification: null, targets: [billing] }),
        );
        expect(checked.outcome).toBe("released");

        expect(yield* Firsts.ofRequest(heldBack.request.id)).toEqual({
          first: true,
        });
        expect(yield* Firsts.ofRequest(taken.request.id)).toEqual({
          first: false,
          earlierAt: at(start),
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the first delivery delivered is the first, even when an older one is still owed",
    () =>
      Effect.gen(function* () {
        const start = DateTime.toEpochMillis(yield* DateTime.now);
        const older = deliveryOf(yield* receive);
        const newer = deliveryOf(yield* receive);

        expect(yield* Firsts.ofDelivery(older)).toEqual({
          first: false,
          earlierAt: null,
        });
        yield* TestClock.adjust("1 second");
        yield* attempt(newer, responded(200));
        yield* TestClock.adjust("1 second");
        yield* attempt(older, responded(204));

        expect(yield* Firsts.ofDelivery(older)).toEqual({
          first: false,
          earlierAt: at(start + 1000),
        });
        expect(yield* Firsts.ofDelivery(newer)).toEqual({ first: true });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a failed delivery is never the first delivered, nor holds the place of one",
    () =>
      Effect.gen(function* () {
        const failed = deliveryOf(yield* receive);
        const delivered = deliveryOf(yield* receive);

        yield* attempt(failed, responded(500));
        yield* TestClock.adjust("1 second");
        yield* attempt(delivered, responded(200));

        expect((yield* Firsts.ofDelivery(failed)).first).toBe(false);
        expect(yield* Firsts.ofDelivery(delivered)).toEqual({ first: true });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "two delivered in the same millisecond: the lower identifier is the first",
    () =>
      Effect.gen(function* () {
        const one = deliveryOf(yield* receive);
        const two = deliveryOf(yield* receive);

        yield* attempt(two, responded(200));
        yield* attempt(one, responded(200));

        expect((yield* Firsts.ofDelivery(one)).first).toBe(true);
        expect((yield* Firsts.ofDelivery(two)).first).toBe(false);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a delivery not stored is not the first, and says nothing more",
    () =>
      Effect.gen(function* () {
        const unknown = yield* DeliveryId.generate.pipe(
          Effect.provide(SecureRandom.layerWebCrypto),
        );
        expect(yield* Firsts.ofDelivery(unknown)).toEqual({
          first: false,
          earlierAt: null,
        });
      }).pipe(Effect.provide(TestLayer)),
  );
});
