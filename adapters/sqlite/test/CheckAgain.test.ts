/**
 * Checking held requests again (docs/signatures.md, "Checking again"), run
 * for real against SQLite in memory, with the check itself given by the
 * test as the environment object gives it (`Judge`): each outcome, what is
 * stored and logged and told for it, the same request checked twice and at
 * once, the bulk form across batches and narrowed by source, a paused
 * environment, a check that cannot be made, and what is counted.
 *
 * That a timestamp is read against when the request arrived, with the
 * real secrets and check, is `Verification.test.ts`'s neighbour,
 * `CheckAgainSigned.test.ts`.
 */
import { describe, expect } from "bun:test";
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import type { Judgement } from "@durablehooks/delivery/application/Rechecks";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { RequestRepository } from "@durablehooks/delivery/application/RequestRepository";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  Verification,
  type VerificationMode,
} from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { asc, eq, sql } from "drizzle-orm";
import { DateTime, Effect, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import {
  changeLog,
  requests as requestsTable,
  routing,
  usageHours,
} from "../src/schema.ts";
import { receiveInput, TestLayer, TestQueue, TestWakeup } from "./support.ts";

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

const noon = Date.UTC(2026, 11, 1, 12, 0, 0);

const failed = (
  reason = "NoMatch",
  mode: VerificationMode = "enforce",
): Verification =>
  new Verification({
    status: "failed",
    mode,
    reason,
    scheme: "stripe",
    check: { steps: [], verdict: { _tag: "Failed", reason: { _tag: reason } } },
  });

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: { steps: [], verdict: { _tag: "Verified" } },
});

/** A webhook from `source` with `verification`, held when it failed. */
const receive = (
  verification: Verification | null,
  source = "stripe",
  extra: { readonly test?: boolean } = {},
) =>
  Effect.flatMap(Effect.service(Requests), (requests) =>
    requests.receive(
      receiveInput({
        path: `/${source}`,
        source,
        verification,
        targets: [billing],
        test: extra.test ?? false,
      }),
    ),
  );

/** A judge that always reaches `verification`, sending to `targets`. */
const judgeAs =
  (
    verification: Verification | null,
    targets: ReadonlyArray<DeliveryTarget> = [billing, audit],
  ) =>
  (_request: ReceivedRequest) =>
    Effect.succeed<Judgement>({ verification, targets });

const checkAgain = (
  id: RequestId,
  judge: (request: ReceivedRequest) => Effect.Effect<Judgement, unknown>,
) => Effect.flatMap(Effect.service(Rechecks), (r) => r.checkAgain(id, judge));

/** What the queue was given since last asked, by delivery. */
const queued = Effect.gen(function* () {
  const queue = yield* TestQueue;
  const messages = yield* Ref.getAndSet(queue.messages, []);
  return messages.map((message) => message.deliveryId);
});

/** The kinds of the change log's rows about a request, in order. */
const logged = (id: RequestId) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const rows = yield* db
      .select({ kind: changeLog.kind })
      .from(changeLog)
      .where(eq(changeLog.subjectId, id))
      .orderBy(asc(changeLog.seq));
    return rows.map((row) => row.kind);
  });

const stored = (id: RequestId) =>
  Effect.flatMap(Effect.service(Requests), (requests) => requests.get(id));

const deliveriesOf = (id: RequestId) =>
  Effect.flatMap(Effect.service(DeliveryRepository), (repository) =>
    repository.ofRequest(id),
  );

describe("Checking a held request again", () => {
  it.effect(
    "one that passes is given its deliveries, now, its verdict stored and the check logged",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed());
        expect(held.held).toBe(true);
        expect(yield* queued).toEqual([]);

        yield* TestClock.adjust("1 hour");
        const checked = yield* checkAgain(held.request.id, judgeAs(verified));

        expect(checked.outcome).toBe("verified");
        expect(checked.source).toBe("stripe");
        expect(checked.verification?.status).toBe("verified");
        expect(checked.deliveries).toHaveLength(2);
        const request = yield* stored(held.request.id);
        expect(request.held).toBe(false);
        expect(request.verification?.status).toBe("verified");
        const given = yield* deliveriesOf(held.request.id);
        expect(given.map((delivery) => delivery.destination)).toEqual([
          "billing",
          "audit",
        ]);
        // Created when it was checked again, not when it arrived.
        expect(
          given.every(
            (delivery) =>
              DateTime.toEpochMillis(delivery.createdAt) === noon + 3_600_000,
          ),
        ).toBe(true);
        expect(yield* queued).toEqual([...checked.deliveries]);
        expect(yield* logged(held.request.id)).toEqual([
          "RequestReceived",
          "RequestCheckedAgain",
        ]);
        // No longer among the requests sent nowhere.
        const db = yield* Database;
        const [row] = yield* db
          .select({ count: requestsTable.deliveryCount })
          .from(requestsTable)
          .where(eq(requestsTable.id, held.request.id));
        expect(row?.count).toBe(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one that fails again stays held, with this check's verdict, and nothing is delivered",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed("NoSecret"));
        const checked = yield* checkAgain(
          held.request.id,
          judgeAs(failed("NoMatch")),
        );

        expect(checked.outcome).toBe("held");
        expect(checked.deliveries).toEqual([]);
        const request = yield* stored(held.request.id);
        expect(request.held).toBe(true);
        expect(request.verification?.reason).toBe("NoMatch");
        expect(yield* deliveriesOf(held.request.id)).toEqual([]);
        expect(yield* queued).toEqual([]);
        expect(yield* logged(held.request.id)).toEqual([
          "RequestReceived",
          "RequestCheckedAgain",
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one whose source no longer verifies is released with no verdict, and one whose source now reports with its failed one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const first = yield* receive(failed());
        const second = yield* receive(failed());

        const unverified = yield* checkAgain(first.request.id, judgeAs(null));
        expect(unverified.outcome).toBe("released");
        expect(unverified.verification).toBeNull();
        expect((yield* stored(first.request.id)).verification).toBeNull();
        expect(yield* deliveriesOf(first.request.id)).toHaveLength(2);

        const reported = yield* checkAgain(
          second.request.id,
          judgeAs(failed("NoMatch", "report")),
        );
        expect(reported.outcome).toBe("released");
        expect(reported.verification?.mode).toBe("report");
        const request = yield* stored(second.request.id);
        expect(request.verification?.status).toBe("failed");
        expect(request.held).toBe(false);
        expect(yield* deliveriesOf(second.request.id)).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request not held is left alone, and the answer says so", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const unchecked = yield* receive(null);
      const good = yield* receive(verified);
      const reported = yield* receive(failed("NoMatch", "report"));
      yield* queued;
      // A judge that would fail the call, were it asked.
      const never = () => Effect.die("a request not held is never judged");

      for (const received of [unchecked, good, reported]) {
        const checked = yield* checkAgain(received.request.id, never);
        expect(checked).toEqual({
          requestId: received.request.id,
          source: "stripe",
          outcome: "notHeld",
          verification: received.request.verification,
          deliveries: [],
          test: false,
        });
        expect(yield* logged(received.request.id)).toEqual(["RequestReceived"]);
      }
      expect(yield* queued).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("one that does not exist is not found", () =>
    Effect.gen(function* () {
      const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      const error = yield* checkAgain(id, judgeAs(verified)).pipe(Effect.flip);
      expect(error).toEqual(new RequestNotFound({ id }));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("checked twice, it is given its deliveries once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const held = yield* receive(failed());
      const first = yield* checkAgain(held.request.id, judgeAs(verified));
      const second = yield* checkAgain(held.request.id, judgeAs(verified));

      expect(first.outcome).toBe("verified");
      expect(second.outcome).toBe("notHeld");
      expect(yield* deliveriesOf(held.request.id)).toHaveLength(2);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "checked twice at once, one gives the deliveries and the other finds it no longer held",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed());
        // Each check waits, as decrypting and an HMAC do, so both have
        // read it held before either writes.
        const slow = (request: ReceivedRequest) =>
          Effect.andThen(Effect.yieldNow, judgeAs(verified)(request));
        const both = yield* Effect.all(
          [
            checkAgain(held.request.id, slow),
            checkAgain(held.request.id, slow),
          ],
          { concurrency: "unbounded" },
        );

        expect(both.map((checked) => checked.outcome).sort()).toEqual([
          "notHeld",
          "verified",
        ]);
        expect(yield* deliveriesOf(held.request.id)).toHaveLength(2);
        expect(yield* logged(held.request.id)).toEqual([
          "RequestReceived",
          "RequestCheckedAgain",
        ]);
        expect(yield* queued).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a bulk check overlapping a single one gives each delivery once",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed());
        const slow = (request: ReceivedRequest) =>
          Effect.andThen(Effect.yieldNow, judgeAs(verified)(request));
        const rechecks = yield* Rechecks;
        const [one, bulk] = yield* Effect.all(
          [
            rechecks.checkAgain(held.request.id, slow),
            rechecks.checkAgainMatching({}, slow),
          ],
          { concurrency: "unbounded" },
        );

        const outcomes = [
          one.outcome,
          ...bulk.checked.map((checked) => checked.outcome),
        ];
        expect(outcomes.filter((outcome) => outcome === "verified")).toEqual([
          "verified",
        ]);
        expect(yield* deliveriesOf(held.request.id)).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "while paused, its deliveries are stored, due at once, and told to nobody",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed());
        yield* (yield* Pauses).pause;
        const wakeup = yield* TestWakeup;
        yield* Ref.set(wakeup.at, Option.none());
        yield* TestClock.adjust("10 minutes");

        const checked = yield* checkAgain(held.request.id, judgeAs(verified));

        expect(checked.outcome).toBe("verified");
        expect(yield* queued).toEqual([]);
        expect(yield* Ref.get(wakeup.at)).toEqual(Option.none());
        const given = yield* deliveriesOf(held.request.id);
        expect(given).toHaveLength(2);
        const now = noon + 10 * 60_000;
        for (const delivery of given) {
          expect(delivery.status).toBe("pending");
          expect(DateTime.toEpochMillis(delivery.dueAt!)).toBe(now);
        }
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a check that cannot be made changes nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const held = yield* receive(failed());
      const error = yield* checkAgain(held.request.id, () =>
        Effect.fail("the secrets key could not be read" as const),
      ).pipe(Effect.flip);

      expect(error).toBe("the secrets key could not be read");
      expect((yield* stored(held.request.id)).held).toBe(true);
      expect(yield* logged(held.request.id)).toEqual(["RequestReceived"]);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Checking every held request again", () => {
  it.effect(
    "goes a hundred at a time, newest first, narrowed to a source, past those still held",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        // 130 held from stripe, of which every tenth will fail again, and
        // 5 held from github, received in turn.
        const stripe: Array<RequestId> = [];
        for (let index = 0; index < 130; index++) {
          stripe.push((yield* receive(failed())).request.id);
          yield* TestClock.adjust("1 millis");
        }
        const github: Array<RequestId> = [];
        for (let index = 0; index < 5; index++) {
          github.push((yield* receive(failed(), "github")).request.id);
        }
        yield* queued;
        const stillHeld = new Set(
          stripe.filter((_, index) => index % 10 === 0),
        );
        const judge = (request: ReceivedRequest) =>
          Effect.succeed<Judgement>({
            verification: stillHeld.has(request.id)
              ? failed("NoMatch")
              : verified,
            targets: [billing],
          });
        const rechecks = yield* Rechecks;

        const first = yield* rechecks.checkAgainMatching(
          { source: "stripe" },
          judge,
        );
        expect(first.checked).toHaveLength(100);
        // Newest first.
        expect(first.checked.map((checked) => checked.requestId)).toEqual(
          [...stripe].reverse().slice(0, 100),
        );
        expect(first.next).toBe(stripe[30]!);
        const second = yield* rechecks.checkAgainMatching(
          { source: "stripe", before: first.next ?? undefined },
          judge,
        );
        expect(second.checked).toHaveLength(30);
        expect(second.next).toBeNull();

        const all = [...first.checked, ...second.checked];
        expect(all.filter((c) => c.outcome === "held")).toHaveLength(13);
        expect(all.filter((c) => c.outcome === "verified")).toHaveLength(117);
        // Each released one queued once: a statement for each bound, at
        // most a hundred values.
        expect(yield* queued).toHaveLength(117);
        // GitHub's were not touched.
        for (const id of github) {
          expect((yield* stored(id)).held).toBe(true);
        }
        const repository = yield* RequestRepository;
        expect(
          yield* repository.heldCount({ source: "stripe", limit: 101 }),
        ).toBe(13);
        expect(
          yield* repository.heldCount({ source: "github", limit: 101 }),
        ).toBe(5);

        // From the start again, only those still held are taken.
        const again = yield* rechecks.checkAgainMatching({}, judge);
        expect(again.checked).toHaveLength(18);
        expect(again.next).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "judges every one before writing any, so a check that cannot be made changes nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const ids: Array<RequestId> = [];
        for (let index = 0; index < 3; index++) {
          ids.push((yield* receive(failed())).request.id);
        }
        let asked = 0;
        const judge = (request: ReceivedRequest) =>
          ++asked === 3
            ? Effect.fail("unreadable" as const)
            : judgeAs(verified)(request);
        const error = yield* (yield* Rechecks)
          .checkAgainMatching({}, judge)
          .pipe(Effect.flip);

        expect(error).toBe("unreadable");
        for (const id of ids) {
          expect((yield* stored(id)).held).toBe(true);
          expect(yield* deliveriesOf(id)).toEqual([]);
        }
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a routing edit between commits leaves the committed prefix counted and announced once",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const older = (yield* receive(failed())).request.id;
        yield* TestClock.adjust("1 millis");
        const newer = (yield* receive(failed())).request.id;
        yield* queued;
        const db = yield* Database;
        yield* db
          .insert(routing)
          .values({ id: 1, version: 1, appliedAt: noon, definition: {} });
        yield* db.run(sql`CREATE TRIGGER move_handler AFTER UPDATE ON requests
          BEGIN UPDATE routing SET version = 2; END`);
        const rechecks = yield* Rechecks;
        const judge = judgeAs(verified, [billing]);
        const page = yield* rechecks.checkAgainMatching(
          { routingVersion: 1 },
          judge,
        );
        expect(page.checked.map((c) => c.requestId)).toEqual([newer]);
        expect(page.next).toBe(newer);
        expect(yield* queued).toHaveLength(1);
        const refused = yield* rechecks
          .checkAgainMatching({ routingVersion: 1, before: newer }, judge)
          .pipe(Effect.flip);
        expect(refused._tag).toBe("CheckAgainScopeChanged");
        expect((yield* stored(older)).held).toBe(true);
        expect(yield* deliveriesOf(older)).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a reviewed scope: through the newest reviewed, the sender's or the tests, and refused whole where they would go elsewhere",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const first = (yield* receive(failed())).request.id;
        yield* TestClock.adjust("1 millis");
        const test = (yield* receive(failed(), "stripe", { test: true }))
          .request.id;
        yield* TestClock.adjust("1 millis");
        const reviewed = (yield* receive(failed())).request.id;
        yield* TestClock.adjust("1 millis");
        // Held after the person reviewed what they would check.
        const later = (yield* receive(failed())).request.id;
        yield* queued;
        const rechecks = yield* Rechecks;
        const confirmed = [
          { destination: "billing", via: "dispatch" },
        ] as const;

        // The handler kept its name and transport, but its URL changed
        // while the asynchronous judge was running.
        const db = yield* Database;
        const moved = yield* rechecks
          .checkAgainMatching(
            {
              source: "stripe",
              through: reviewed,
              expect: confirmed,
              routingVersion: 0,
            },
            (request) =>
              judgeAs(verified, [
                { ...billing, url: "https://example.com/second" },
              ])(request).pipe(
                Effect.tap(() =>
                  db
                    .insert(routing)
                    .values({
                      id: 1,
                      version: 1,
                      appliedAt: noon,
                      definition: {},
                    })
                    .onConflictDoNothing(),
                ),
              ),
          )
          .pipe(Effect.flip);
        expect(moved._tag).toBe("CheckAgainScopeChanged");
        // Routing now sends to audit too: refused, and nothing written.
        const refused = yield* rechecks
          .checkAgainMatching(
            {
              source: "stripe",
              through: reviewed,
              origin: "sender",
              expect: confirmed,
            },
            judgeAs(verified, [billing, audit]),
          )
          .pipe(Effect.flip);
        expect(refused._tag).toBe("CheckAgainScopeChanged");
        expect(refused.message).toBe(
          "Where these webhooks go changed after you reviewed them. Nothing more was sent. Review them again.",
        );
        for (const id of [first, test, reviewed, later]) {
          expect((yield* stored(id)).held).toBe(true);
          expect(yield* deliveriesOf(id)).toEqual([]);
        }
        expect(yield* queued).toEqual([]);
        // Reached through dh listen rather than its URL is elsewhere too.
        const switched = yield* rechecks
          .checkAgainMatching(
            { source: "stripe", through: reviewed, expect: confirmed },
            judgeAs(verified, [{ ...billing, via: "listen" }]),
          )
          .pipe(Effect.flip);
        expect(switched._tag).toBe("CheckAgainScopeChanged");
        // Failing again goes nowhere, so it never trips the guard.
        const stillHeld = yield* rechecks.checkAgainMatching(
          { source: "stripe", through: reviewed, expect: confirmed },
          judgeAs(failed(), [billing, audit]),
        );
        expect(stillHeld.checked.map((c) => c.outcome)).toEqual([
          "held",
          "held",
          "held",
        ]);

        // As reviewed: the sender's up to the newest reviewed, only.
        const sender = yield* rechecks.checkAgainMatching(
          {
            source: "stripe",
            through: reviewed,
            origin: "sender",
            expect: confirmed,
          },
          judgeAs(verified, [billing]),
        );
        expect(sender.checked.map((c) => c.requestId)).toEqual([
          reviewed,
          first,
        ]);
        expect(sender.checked.every((c) => c.test === false)).toBe(true);
        expect(yield* queued).toHaveLength(2);
        expect((yield* stored(test)).held).toBe(true);
        expect((yield* stored(later)).held).toBe(true);

        // The test events alone, when asked.
        const tests = yield* rechecks.checkAgainMatching(
          { source: "stripe", through: later, origin: "test" },
          judgeAs(failed()),
        );
        expect(tests.checked.map((c) => [c.requestId, c.test])).toEqual([
          [test, true],
        ]);
        const repository = yield* RequestRepository;
        expect(
          yield* repository.heldCount({
            source: "stripe",
            limit: 101,
            origin: "sender",
          }),
        ).toBe(1);
        expect(
          yield* repository.heldCount({
            source: "stripe",
            limit: 101,
            origin: "test",
          }),
        ).toBe(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("with nothing held, checks nothing", () =>
    Effect.gen(function* () {
      yield* receive(verified);
      const batch = yield* (yield* Rechecks).checkAgainMatching(
        {},
        judgeAs(verified),
      );
      expect(batch).toEqual({ checked: [], next: null });
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("What is counted of a request checked again", () => {
  /** Every hour of the meter, as stored. */
  const meter = Effect.gen(function* () {
    const db = yield* Database;
    const rows = yield* db
      .select()
      .from(usageHours)
      .orderBy(asc(usageHours.hour));
    return rows.map((row) => ({
      hour: new Date(row.hour).toISOString(),
      requests: row.requests,
      requestBytes: row.requestBytes,
      requestsRejected: row.requestsRejected,
    }));
  });

  it.effect(
    "released, it is a request and its bytes in the hour it was released; rejected stays where it arrived",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const held = yield* receive(failed());
        yield* TestClock.adjust("2 hours");
        yield* checkAgain(held.request.id, judgeAs(verified));

        const size = held.request.bodySize;
        expect(yield* meter).toEqual([
          {
            hour: "2026-12-01T12:00:00.000Z",
            requests: 0,
            requestBytes: 0,
            requestsRejected: 1,
          },
          {
            hour: "2026-12-01T14:00:00.000Z",
            requests: 1,
            requestBytes: size,
            requestsRejected: 0,
          },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("still held, nothing more is counted", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const held = yield* receive(failed());
      yield* checkAgain(held.request.id, judgeAs(failed()));
      expect(yield* meter).toEqual([
        {
          hour: "2026-12-01T12:00:00.000Z",
          requests: 0,
          requestBytes: 0,
          requestsRejected: 1,
        },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a test event's request is counted on no meter, held, delivered or released",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive(verified, "stripe", { test: true });
        const held = yield* receive(failed(), "stripe", { test: true });
        yield* checkAgain(held.request.id, judgeAs(verified));
        expect(yield* meter).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the activity's held stays what was held when it arrived; held now is what still is",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const first = yield* receive(failed());
        yield* receive(failed());
        yield* checkAgain(first.request.id, judgeAs(verified));

        const verdicts = yield* (yield* ActivityOverview).verdicts(["stripe"]);
        const stripe = verdicts.sources.find(
          (each) => each.source === "stripe",
        );
        expect(stripe?.held).toBe(2);
        expect(stripe?.heldNow).toEqual({ count: 1, more: false });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "held now says how many are the sender's, apart from test events",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        for (let index = 0; index < 6; index++) {
          yield* receive(failed(), "stripe", { test: true });
        }
        const overview = yield* ActivityOverview;
        const onlyTests = yield* overview.verdicts(["stripe"]);
        expect(onlyTests.sources[0]?.heldNow).toEqual({
          count: 6,
          more: false,
        });
        expect(onlyTests.sources[0]?.heldFromSender).toEqual({
          count: 0,
          more: false,
        });
        yield* receive(failed());
        const mixed = yield* overview.verdicts(["stripe"]);
        expect(mixed.sources[0]?.heldFromSender).toEqual({
          count: 1,
          more: false,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("held now is counted to a hundred, and says more beyond", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      for (let index = 0; index < 101; index++) {
        yield* receive(failed());
      }
      const verdicts = yield* (yield* ActivityOverview).verdicts(["stripe"]);
      expect(verdicts.sources[0]?.heldNow).toEqual({ count: 100, more: true });
    }).pipe(Effect.provide(TestLayer)),
  );
});
