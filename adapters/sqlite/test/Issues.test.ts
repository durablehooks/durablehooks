/**
 * Issues, run for real against SQLite in memory: opened by a destination's
 * first failed attempt in the attempt's own transaction, counted by the
 * attempts after it, resolved by the next success to the destination or by
 * a person, acknowledged by a person, never opened again once resolved,
 * and never opened while the environment is paused. A machine's delivery
 * no machine took opens one too, through the sweep.
 */
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import { Issues } from "@durablehooks/delivery/application/Issues";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import {
  type AttemptOutcome,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import {
  type DeliveryTarget,
  type DeliveryVia,
  maxWaitForMachine,
} from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Duration, Effect, Random, Ref, Option } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { attempts, changeLog, issueDeliveries, issues } from "../src/schema.ts";
import {
  receiveInput,
  TestIssueListener,
  TestLayer,
  testLayerWith,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
const audit = {
  destination: "audit",
  url: "https://audit.example.com/in",
  timeoutSeconds: 5,
  via: "dispatch",
} satisfies DeliveryTarget;
const mine = {
  destination: "mine",
  url: "http://localhost:3000/mine",
  timeoutSeconds: 30,
  via: "listen",
} satisfies DeliveryTarget;

const answered = (status: number) =>
  new Responded({
    status,
    contentType: "text/plain",
    bodyExcerpt: new TextEncoder().encode(String(status)),
  });
const ok = answered(200);

/** Receives a request for the targets, and answers its deliveries. */
const receive = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(receiveInput({ targets }));
    return received.deliveries;
  });

/** Receives one request for `target`, and answers its one delivery. */
const deliveryTo = (target: DeliveryTarget) =>
  Effect.map(receive(target), ([id]) => id!);

/** Claims a delivery as its dispatcher would, and reports an attempt. */
const attempt = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const claimed = yield* by === "dispatch"
      ? deliveries.claim(deliveryId)
      : deliveries.take;
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: Option.getOrThrow(claimed).claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 42,
          outcome,
        },
        by,
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** Every issue stored, the newest opened first. */
const all = Effect.gen(function* () {
  const use = yield* Issues;
  return (yield* use.list({ limit: 100 })).items;
});

/** The change log's kinds, in order. */
const logged = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select({ kind: changeLog.kind, payload: changeLog.payload })
    .from(changeLog)
    .orderBy(asc(changeLog.seq));
  return rows;
});

/** No jitter: a retry is ready exactly at the end of its wait. */
const noJitter = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Random.Random, {
    nextDoubleUnsafe: () => 0,
    nextIntUnsafe: () => 0,
  });

/** Retried twice, a second apart, so a delivery can fail three times. */
const Retrying = testLayerWith([Duration.seconds(1), Duration.seconds(1)]);

const start = Date.UTC(2026, 11, 1, 12, 0, 0);

describe("Issues on SQLite", () => {
  it.effect(
    "a failed attempt opens an issue in its own transaction, and the log says so after it",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const listener = yield* TestIssueListener;
        yield* TestClock.setTime(start);
        const id = yield* deliveryTo(billing);

        yield* attempt(id, answered(503));
        const [issue] = yield* all;
        const [stored] = yield* db.select().from(attempts);
        const log = yield* logged;

        expect(issue).toMatchObject({
          destination: "billing",
          kind: "503",
          state: "open",
          attemptsFailed: 1,
          deliveriesAffected: 1,
          last: {
            deliveryId: id,
            attemptId: stored!.id,
            failure: { _tag: "Responded", status: 503 },
          },
        });
        expect(DateTime.toEpochMillis(issue!.firstSeenAt)).toBe(start);
        expect(log.slice(-2).map((row) => row.kind)).toEqual([
          "AttemptRecorded",
          "IssueOpened",
        ]);
        expect(log.at(-1)?.payload).toMatchObject({
          issueId: issue!.id,
          destination: "billing",
          kind: "503",
          deliveryId: id,
          attemptsFailed: 1,
        });
        // Never a body, a header or a URL.
        expect(JSON.stringify(log.at(-1)?.payload)).not.toContain("localhost");
        expect(
          (yield* Ref.get(listener.heard)).map((event) => event._tag),
        ).toEqual(["IssueOpened"]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "further failures of its kind count in it: every attempt, and each delivery once",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const first = yield* deliveryTo(billing);
        const second = yield* deliveryTo(billing);

        yield* attempt(first, answered(503));
        yield* TestClock.adjust("2 seconds");
        yield* attempt(first, answered(503));
        yield* attempt(second, answered(503));
        yield* TestClock.adjust("2 seconds");
        yield* attempt(second, answered(503));

        const found = yield* all;
        const log = yield* logged;

        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          attemptsFailed: 4,
          deliveriesAffected: 2,
          last: { deliveryId: second },
        });
        expect(DateTime.toEpochMillis(found[0]!.lastSeenAt)).toBe(start + 4000);
        expect(log.filter((row) => row.kind === "IssueOpened")).toHaveLength(1);
      }).pipe(noJitter, Effect.provide(Retrying)),
  );

  it.effect("each kind of failure is an issue of its own", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* attempt(yield* deliveryTo(billing), answered(503));
      yield* attempt(
        yield* deliveryTo(billing),
        new TimedOut({ afterMillis: 30_000 }),
      );
      yield* attempt(
        yield* deliveryTo(billing),
        new Unreachable({ reason: "connection refused" }),
      );
      yield* attempt(yield* deliveryTo(audit), answered(503));

      const found = yield* all;
      expect(found.map((issue) => [issue.destination, issue.kind])).toEqual([
        ["audit", "503"],
        ["billing", "unreachable"],
        ["billing", "timeout"],
        ["billing", "503"],
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the next success to the destination resolves all of its live issues, and none of another's",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const use = yield* Issues;
        yield* TestClock.setTime(start);
        yield* attempt(yield* deliveryTo(billing), answered(503));
        yield* attempt(
          yield* deliveryTo(billing),
          new TimedOut({ afterMillis: 30_000 }),
        );
        yield* attempt(yield* deliveryTo(audit), answered(503));
        const timedOut = (yield* all).find((issue) => issue.kind === "timeout");
        yield* use.acknowledge(timedOut!.id, "usr_1");

        yield* TestClock.adjust("1 minute");
        const delivered = yield* deliveryTo(billing);
        yield* attempt(delivered, ok);

        const found = yield* all;
        const log = yield* logged;
        expect(found.map((issue) => [issue.destination, issue.state])).toEqual([
          ["audit", "open"],
          ["billing", "resolved"],
          ["billing", "resolved"],
        ]);
        expect(found[1]?.resolved).toMatchObject({
          _tag: "Delivered",
          deliveryId: delivered,
        });
        expect(found[1]?.acknowledged?.by).toBe("usr_1");
        expect(log.slice(-2).map((row) => row.kind)).toEqual([
          "IssueResolved",
          "IssueResolved",
        ]);
        // What they counted is not kept once they are resolved.
        const counted = yield* db.select().from(issueDeliveries);
        expect(counted.map((row) => row.issueId)).toEqual([found[0]!.id]);
        expect((yield* use.list({ limit: 10 })).live).toEqual({
          count: 1,
          more: false,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a resolved issue is never opened again: the next failure opens a new one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* attempt(yield* deliveryTo(billing), answered(503));
        yield* attempt(yield* deliveryTo(billing), ok);
        yield* attempt(yield* deliveryTo(billing), answered(503));

        const found = yield* all;
        expect(
          found.map((issue) => [issue.state, issue.attemptsFailed]),
        ).toEqual([
          ["open", 1],
          ["resolved", 1],
        ]);
        expect(found[0]!.id).not.toBe(found[1]!.id);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "paused, an attempt under way opens no issue, but counts in one open already",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        yield* TestClock.setTime(start);
        const toBilling = yield* deliveryTo(billing);
        const toAudit = yield* deliveryTo(audit);
        yield* attempt(toBilling, answered(503));

        // Both handed out, then the environment is paused while they are
        // under way.
        yield* TestClock.adjust("2 seconds");
        const jobs = [
          Option.getOrThrow(yield* deliveries.claim(toBilling)),
          Option.getOrThrow(yield* deliveries.claim(toAudit)),
        ];
        yield* pauses.pause;
        for (const { deliveryId, claimId } of jobs) {
          yield* deliveries.recordAttempt(
            {
              deliveryId,
              claimId,
              startedAt: yield* DateTime.now,
              durationMillis: 42,
              outcome: answered(503),
            },
            "dispatch",
          );
        }

        const found = yield* all;
        expect(
          found.map((issue) => [issue.destination, issue.attemptsFailed]),
        ).toEqual([["billing", 2]]);
      }).pipe(noJitter, Effect.provide(Retrying)),
  );

  it.effect(
    "a machine's delivery no machine took opens an unreachable issue, through the sweep",
    () =>
      Effect.gen(function* () {
        const sweep = yield* Sweep;
        yield* TestClock.setTime(start);
        yield* deliveryTo(mine);

        yield* TestClock.adjust(maxWaitForMachine);
        yield* sweep.run;
        yield* TestClock.adjust("1 minute");
        yield* sweep.run;

        const found = yield* all;
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          destination: "mine",
          kind: "unreachable",
          last: { failure: { _tag: "Unreachable" } },
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's failed attempt opens one, as a dispatcher's does",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const id = yield* deliveryTo(mine);
        yield* attempt(id, answered(500), "listen");

        const found = yield* all;
        expect(found.map((issue) => [issue.destination, issue.kind])).toEqual([
          ["mine", "500"],
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a person acknowledges an open issue and resolves a live one; past that, it is answered as it is",
    () =>
      Effect.gen(function* () {
        const use = yield* Issues;
        const listener = yield* TestIssueListener;
        yield* TestClock.setTime(start);
        yield* attempt(yield* deliveryTo(billing), answered(503));
        const [issue] = yield* all;

        yield* TestClock.adjust("1 minute");
        const acknowledged = yield* use.acknowledge(issue!.id, "usr_1");
        const again = yield* use.acknowledge(issue!.id, "usr_2");
        yield* TestClock.adjust("1 minute");
        const resolved = yield* use.resolve(issue!.id, "key_1");
        const twice = yield* use.resolve(issue!.id, "key_2");
        const stored = yield* use.get(issue!.id);
        const log = yield* logged;

        expect(acknowledged.state).toBe("acknowledged");
        expect(acknowledged.acknowledged?.by).toBe("usr_1");
        expect(again.acknowledged?.by).toBe("usr_1");
        expect(resolved.state).toBe("resolved");
        expect(resolved.resolved).toMatchObject({
          _tag: "ByHand",
          by: "key_1",
        });
        expect(twice.resolved).toMatchObject({ by: "key_1" });
        expect(stored).toEqual(resolved);
        expect(log.slice(-2).map((row) => [row.kind, row.payload])).toEqual([
          [
            "IssueAcknowledged",
            expect.objectContaining({ by: "usr_1", kind: "503" }),
          ],
          [
            "IssueResolved",
            expect.objectContaining({ by: "key_1", deliveryId: null }),
          ],
        ]);
        expect(
          (yield* Ref.get(listener.heard)).map((event) => event._tag),
        ).toEqual(["IssueOpened", "IssueAcknowledged", "IssueResolved"]);

        // Resolved by hand, the next failure opens a new one.
        yield* attempt(yield* deliveryTo(billing), answered(503));
        expect((yield* all).map((each) => each.state)).toEqual([
          "open",
          "resolved",
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an issue that is not there is IssueNotFound", () =>
    Effect.gen(function* () {
      const use = yield* Issues;
      const missing = IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      for (const asked of [
        use.get(missing),
        use.acknowledge(missing, "usr_1"),
        use.resolve(missing, "usr_1"),
      ]) {
        expect(yield* Effect.flip(asked)).toBeInstanceOf(IssueNotFound);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a list narrows to a state, pages newest first, and counts what is live",
    () =>
      Effect.gen(function* () {
        const use = yield* Issues;
        yield* TestClock.setTime(start);
        // Three destinations' 503s; the second acknowledged, the first
        // resolved.
        const targets = ["one", "two", "three"].map(
          (destination): DeliveryTarget => ({ ...billing, destination }),
        );
        for (const target of targets) {
          yield* attempt(yield* deliveryTo(target), answered(503));
          yield* TestClock.adjust("1 second");
        }
        const [three, two, one] = yield* all;
        yield* use.acknowledge(two!.id, "usr_1");
        yield* use.resolve(one!.id, "usr_1");

        const ids = (page: {
          readonly items: ReadonlyArray<{ id: IssueId }>;
        }) => page.items.map((issue) => issue.id);
        const firstPage = yield* use.list({ limit: 2 });
        const secondPage = yield* use.list({
          limit: 2,
          before: firstPage.next ?? undefined,
        });

        expect(ids(firstPage)).toEqual([three!.id, two!.id]);
        expect(ids(secondPage)).toEqual([one!.id]);
        expect(secondPage.next).toBeNull();
        expect(ids(yield* use.list({ limit: 10, state: "open" }))).toEqual([
          three!.id,
        ]);
        expect(
          ids(yield* use.list({ limit: 10, state: "acknowledged" })),
        ).toEqual([two!.id]);
        expect(ids(yield* use.list({ limit: 10, state: "resolved" }))).toEqual([
          one!.id,
        ]);
        expect(ids(yield* use.list({ limit: 10, state: "live" }))).toEqual([
          three!.id,
          two!.id,
        ]);
        expect(firstPage.live).toEqual({ count: 2, more: false });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a success that resolves more issues than a statement may bind stores them all",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        yield* TestClock.setTime(start);
        // 120 kinds of failure to one destination: 120 live issues.
        for (let status = 400; status < 520; status++) {
          yield* attempt(yield* deliveryTo(billing), answered(status));
        }
        expect(
          (yield* db.select().from(issues)).filter(
            (row) => row.state === "open",
          ),
        ).toHaveLength(120);

        yield* attempt(yield* deliveryTo(billing), ok);

        const rows = yield* db.select().from(issues);
        expect(rows.every((row) => row.state === "resolved")).toBe(true);
        expect(yield* db.select().from(issueDeliveries)).toEqual([]);
        const live = (yield* (yield* Issues).list({ limit: 1 })).live;
        expect(live).toEqual({ count: 0, more: false });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a replayed delivery that fails again is counted once", () =>
    Effect.gen(function* () {
      const replays = yield* Replays;
      yield* TestClock.setTime(start);
      const id = yield* deliveryTo(billing);
      yield* attempt(id, answered(503));
      yield* replays.replay(id);
      yield* attempt(id, answered(503));

      const [issue] = yield* all;
      expect(issue).toMatchObject({ attemptsFailed: 2, deliveriesAffected: 1 });
    }).pipe(Effect.provide(TestLayer)),
  );
});
