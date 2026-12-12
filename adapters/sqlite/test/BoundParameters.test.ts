/**
 * The limit on values bound per statement, as a Durable Object's SQLite
 * sets it: how rows and lists are split under it, that the database these
 * tests run on refuses past it as workerd does, and that every use case
 * that writes or reads many rows at once stays under it when given the
 * most the domain allows.
 */
import { describe, expect, test } from "bun:test";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { replayBatchSize } from "@durablehooks/delivery/application/ReplayedBatch";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { maxPageSize } from "@durablehooks/delivery/application/PageSize";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { it } from "@durablehooks/testing/it";
import { count, inArray } from "drizzle-orm";
import { DateTime, Effect, Exit, Option } from "effect";
import {
  chunks,
  columnsOf,
  insertAll,
  maxBoundParameters,
} from "../src/BoundParameters.ts";
import { Database } from "../src/Database.ts";
import { changeLog, deliveries } from "../src/schema.ts";
import { receiveInput, testLayerWith } from "./support.ts";

/** No retries: one failed attempt fails a delivery. */
const NoRetries = testLayerWith([]);

/**
 * Receives requests to `count` destinations in all, four each: few enough
 * that each is stored in one statement, so what a test then does is the
 * first thing to write many rows at once. Returns their deliveries.
 */
const receiveFourAtATime = (
  count: number,
  via: DeliveryTarget["via"] = "dispatch",
) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const all = targets(count, via);
    const received = [];
    for (let start = 0; start < count; start += 4) {
      const { deliveries } = yield* requests.receive(
        receiveInput({ targets: all.slice(start, start + 4) }),
      );
      received.push(...deliveries);
    }
    return received;
  });

/** `count` destinations, sent by `via`. */
const targets = (
  count: number,
  via: DeliveryTarget["via"] = "dispatch",
): Array<DeliveryTarget> =>
  Array.from({ length: count }, (_, index) => ({
    destination: `d${index}`,
    url: `http://localhost:3000/d${index}`,
    timeoutSeconds: 30,
    via,
  }));

const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

const rowsIn = (table: typeof deliveries | typeof changeLog) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const [row] = yield* db.select({ count: count() }).from(table);
    return row?.count;
  });

describe("chunks", () => {
  const items = (length: number) => Array.from({ length }, (_, index) => index);

  test("splits so each run binds at most the limit, in order", () => {
    const runs = chunks(items(45), 19);

    expect(runs.map((run) => run.length)).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 5]);
    expect(runs.flat()).toEqual(items(45));
  });

  test("gives no runs for no items", () => {
    expect(chunks([], 19)).toEqual([]);
  });

  test("keeps exactly the limit in one run, and one over in two", () => {
    expect(chunks(items(100), 1)).toEqual([items(100)]);
    expect(chunks(items(101), 1)).toEqual([items(100), [100]]);
    expect(chunks(items(20), 5).map((run) => run.length)).toEqual([20]);
    expect(chunks(items(21), 5).map((run) => run.length)).toEqual([20, 1]);
  });

  test("refuses an item that alone binds more than the limit", () => {
    expect(() => chunks([1], maxBoundParameters + 1)).toThrow();
  });

  test("counts a row as one value per column of its table", () => {
    expect(columnsOf(deliveries)).toBe(21);
    expect(columnsOf(changeLog)).toBe(5);
  });
});

describe("The database the tests run on", () => {
  it.effect("refuses a statement that binds more than the limit", () =>
    Effect.gen(function* () {
      const db = yield* Database;
      const within = Array.from({ length: maxBoundParameters }, String);
      const over = Array.from({ length: maxBoundParameters + 1 }, String);

      yield* db.select().from(deliveries).where(inArray(deliveries.id, within));
      const refused = yield* Effect.exit(
        db.select().from(deliveries).where(inArray(deliveries.id, over)),
      );

      expect(Exit.isFailure(refused)).toBe(true);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "takes a run of rows split by insertAll, in a transaction, whole or not at all",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const row = (seq: number) => ({
          occurredAt: 0,
          kind: "Test",
          subjectId: `s${seq}`,
          payload: {},
        });
        yield* db.transaction((tx) =>
          insertAll(
            changeLog,
            Array.from({ length: 45 }, (_, i) => row(i)),
            (run) => tx.insert(changeLog).values(run),
          ),
        );
        const failed = yield* Effect.exit(
          db.transaction((tx) =>
            Effect.gen(function* () {
              yield* insertAll(
                changeLog,
                Array.from({ length: 45 }, (_, i) => row(i)),
                (run) => tx.insert(changeLog).values(run),
              );
              return yield* Effect.fail("stop" as const);
            }),
          ),
        );

        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* rowsIn(changeLog)).toBe(45);
      }).pipe(Effect.provide(NoRetries)),
  );
});

describe("Each use case at the most it can be given", () => {
  it.effect(
    "a request routed to 250 destinations is stored with all its deliveries",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const reads = yield* DeliveryReads;

        const received = yield* requests.receive(
          receiveInput({ targets: targets(250) }),
        );
        const stored = yield* reads.ofRequest(received.request.id);

        expect(
          stored.map((detail) => detail.delivery.destination).sort(),
        ).toEqual(
          targets(250)
            .map((target) => target.destination)
            .sort(),
        );
        // The request, and a creation per delivery.
        expect(yield* rowsIn(changeLog)).toBe(251);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a bulk replay of a whole batch of failed deliveries is stored",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const deliveriesOf = yield* Deliveries;
        const replays = yield* Replays;
        const received = yield* receiveFourAtATime(replayBatchSize);
        for (const deliveryId of received) {
          const job = Option.getOrThrow(yield* deliveriesOf.claim(deliveryId));
          yield* deliveriesOf.recordAttempt(
            {
              deliveryId,
              claimId: job.claimId,
              startedAt: yield* DateTime.now,
              durationMillis: 1,
              outcome: serverError,
            },
            "dispatch",
          );
        }

        const batch = yield* replays.replayMatching({ status: "failed" });

        expect(batch.replayed).toHaveLength(replayBatchSize);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a request replayed to 250 destinations it had none for is given them all",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const replays = yield* Replays;
        const received = yield* requests.receive(receiveInput());

        const replayed = yield* replays.replayRequest({
          id: received.request.id,
          targets: targets(250),
        });

        expect(replayed).toHaveLength(250);
        expect(yield* rowsIn(deliveries)).toBe(250);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "resuming gives every one of 250 deliveries waiting for a machine its hour again",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const pauses = yield* Pauses;
        yield* receiveFourAtATime(250, "listen");
        yield* pauses.pause;
        const before = yield* rowsIn(changeLog);

        yield* pauses.resume;

        expect((yield* rowsIn(changeLog)) ?? 0).toBe((before ?? 0) + 250);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("a full page of requests is listed with its counts", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      for (let index = 0; index <= maxPageSize; index++) {
        yield* requests.receive(receiveInput({ targets: targets(1) }));
      }

      const page = yield* requests.list({ limit: maxPageSize });

      expect(page.items).toHaveLength(maxPageSize);
      expect(page.items.every((item) => item.deliveries.pending === 1)).toBe(
        true,
      );
    }).pipe(Effect.provide(NoRetries)),
  );
});
