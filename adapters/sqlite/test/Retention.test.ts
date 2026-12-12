/**
 * Retention, run for real against SQLite in memory with the clock moved:
 * what ages out goes whole (its row, its deliveries, their attempts, the
 * change log's rows about them, and what a live issue kept of them), what
 * waits on a pending delivery stays until it settles, a held request goes
 * at seven days at most, an issue outlives the requests it counted, a run
 * prunes a batch and asks to be woken again, a paused environment is
 * pruned, and with no retention nothing is read, deleted or asked for.
 * The days the environment is told (`Limiting`) win over the deployment's,
 * and past the storage ceiling the oldest settled requests go whatever
 * either says.
 */
import { describe, expect } from "bun:test";
import { Cancels } from "@durablehooks/delivery/application/Cancels";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { Limiting } from "@durablehooks/delivery/application/Limiting";
import { Issues } from "@durablehooks/delivery/application/Issues";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Pruning } from "@durablehooks/delivery/application/Pruning";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Timelines } from "@durablehooks/delivery/application/Timelines";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import * as Retention from "@durablehooks/delivery/domain/Retention";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { count, sql } from "drizzle-orm";
import {
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Random,
  Ref,
} from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import * as LimitsRepositorySqlite from "../src/LimitsRepositorySqlite.ts";
import {
  attempts,
  changeLog,
  deliveries,
  issueDeliveries,
  issues,
  requests,
  usageHours,
} from "../src/schema.ts";
import {
  receiveInput,
  TestRetention,
  TestRetentionWakeup,
  TestStorageSize,
  testLayerWith,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;

const answered = (status: number) =>
  new Responded({
    status,
    contentType: "text/plain",
    bodyExcerpt: new TextEncoder().encode(String(status)),
  });

const held = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {
    steps: [{ _tag: "HeaderFound", header: "stripe-signature", passed: true }],
    verdict: {
      _tag: "Failed",
      reason: { _tag: "NoMatch", compared: "signature" },
    },
  },
});

/** No retries: a failed attempt fails its delivery. */
const NoRetries = testLayerWith([]);
/** One retry, five days on: a delivery stays pending past a short retention. */
const SlowRetry = testLayerWith([Duration.days(5)]);

const start = Date.UTC(2026, 11, 1, 12, 0, 0);

const keepFor = (keep: Duration.Duration) =>
  Effect.flatMap(Effect.service(TestRetention), (retention) =>
    Ref.set(retention.keep, Option.some(keep)),
  );

/** No jitter: a retry is ready exactly at the end of its wait. */
const noJitter = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Random.Random, {
    nextDoubleUnsafe: () => 0,
    nextIntUnsafe: () => 0,
  });

/** Receives one request, routed to `targets`, and answers it. */
const receive = (
  options: {
    readonly targets?: ReadonlyArray<DeliveryTarget>;
    readonly held?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const use = yield* Requests;
    return yield* use.receive(
      receiveInput({
        targets: options.targets ?? [billing],
        verification: options.held ? held : null,
      }),
    );
  });

/** Claims a delivery as its dispatcher would, and reports an attempt. */
const attempt = (deliveryId: DeliveryId, outcome: AttemptOutcome) =>
  Effect.gen(function* () {
    const use = yield* Deliveries;
    const job = Option.getOrThrow(yield* use.claim(deliveryId));
    return yield* use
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

/** How many rows each table that retention prunes holds now. */
const rows = Effect.gen(function* () {
  const db = yield* Database;
  const of = (
    table:
      | typeof requests
      | typeof deliveries
      | typeof attempts
      | typeof changeLog
      | typeof issues
      | typeof issueDeliveries,
  ) =>
    Effect.map(
      db.select({ n: count() }).from(table),
      (found) => found[0]?.n ?? 0,
    );
  return {
    requests: yield* of(requests),
    deliveries: yield* of(deliveries),
    attempts: yield* of(attempts),
    log: yield* of(changeLog),
    issues: yield* of(issues),
    issueDeliveries: yield* of(issueDeliveries),
  };
});

/** The subjects of the change log's rows, in order. */
const subjects = Effect.gen(function* () {
  const db = yield* Database;
  const found = yield* db
    .select({ subjectId: changeLog.subjectId })
    .from(changeLog);
  return found.map((row) => row.subjectId);
});

const run = Effect.flatMap(Effect.service(Pruning), (pruning) => pruning.run);

const wakeupAt = Effect.flatMap(Effect.service(TestRetentionWakeup), (wakeup) =>
  Ref.get(wakeup.at),
);

describe("Retention on SQLite", () => {
  it.effect(
    "a request older than the retention goes whole, with its deliveries, attempts and log rows, and nothing else",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(3));
        const old = yield* receive();
        yield* attempt(old.deliveries[0]!, answered(200));
        yield* TestClock.adjust(Duration.days(2));
        const kept = yield* receive();
        yield* attempt(kept.deliveries[0]!, answered(200));
        const before = yield* rows;

        yield* TestClock.adjust(Duration.days(1));
        const pruned = yield* run;

        expect(pruned.requests).toBe(1);
        expect(pruned.deliveries).toBe(1);
        const after = yield* rows;
        expect(before.requests).toBe(2);
        expect(after.requests).toBe(1);
        expect(after.deliveries).toBe(1);
        expect(after.attempts).toBe(1);
        const left = yield* subjects;
        expect(left).not.toContain(old.request.id);
        expect(left).not.toContain(old.deliveries[0]!);
        expect(left).toContain(kept.request.id);
        expect(left).toContain(kept.deliveries[0]!);
        // Exactly the old request's rows went: the newer one's are all kept.
        expect(after.log).toBe(before.log / 2);

        const use = yield* Requests;
        const gone = yield* Effect.exit(use.get(old.request.id));
        expect(Exit.isFailure(gone)).toBe(true);
        expect((yield* use.get(kept.request.id)).id).toBe(kept.request.id);
        const timeline = yield* Effect.exit(
          (yield* Timelines).read(old.request.id),
        );
        expect(Exit.isFailure(timeline)).toBe(true);
        const delivery = yield* Effect.exit(
          (yield* DeliveryReads).get(old.deliveries[0]!),
        );
        expect(Exit.isFailure(delivery)).toBe(true);
        // The usage meter is never pruned.
        const db = yield* Database;
        const meter = yield* db
          .select({ requests: usageHours.requests })
          .from(usageHours);
        expect(meter.reduce((sum, row) => sum + row.requests, 0)).toBe(2);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("a request just inside the retention is kept", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* keepFor(Duration.days(3));
      yield* receive();
      yield* TestClock.adjust(
        Duration.subtract(Duration.days(3), Duration.millis(1)),
      );

      expect((yield* run).requests).toBe(0);
      expect((yield* rows).requests).toBe(1);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a request with a pending delivery waits, however old, and goes once it settles",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(1));
        const received = yield* receive();
        const id = received.deliveries[0]!;
        // Failed once, so pending for its retry, five days on.
        yield* noJitter(attempt(id, answered(503)));
        yield* TestClock.adjust(Duration.days(2));

        const waiting = yield* run;
        expect(waiting.requests).toBe(0);
        expect((yield* rows).requests).toBe(1);
        // Looked at again within the hour.
        expect(waiting.nextRunAt).toEqual(
          DateTime.addDuration(yield* DateTime.now, Retention.atMostEvery),
        );

        yield* TestClock.adjust(Duration.days(3));
        yield* attempt(id, answered(200));
        const settled = yield* run;
        expect(settled.requests).toBe(1);
        expect((yield* rows).requests).toBe(0);
      }).pipe(Effect.provide(SlowRetry)),
  );

  it.effect(
    "a request whose delivery was cancelled goes as one settled any other way",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(1));
        const received = yield* receive();
        yield* (yield* Cancels).cancel(received.deliveries[0]!);
        yield* TestClock.adjust(Duration.days(1));

        expect((yield* run).requests).toBe(1);
        expect(yield* rows).toMatchObject({ requests: 0, deliveries: 0 });
      }).pipe(Effect.provide(SlowRetry)),
  );

  it.effect("a replay that reopens a delivery keeps its request", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* keepFor(Duration.days(1));
      const received = yield* receive();
      const id = received.deliveries[0]!;
      yield* attempt(id, answered(200));
      yield* TestClock.adjust(Duration.days(2));
      yield* (yield* Replays).replay(id);

      expect((yield* run).requests).toBe(0);
      yield* attempt(id, answered(200));
      expect((yield* run).requests).toBe(1);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "under a retention past seven days, a held request goes at seven, the rest later",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(30));
        const heldOne = yield* receive({ held: true });
        const routed = yield* receive();
        yield* attempt(routed.deliveries[0]!, answered(200));

        yield* TestClock.adjust(
          Duration.subtract(Duration.days(7), Duration.millis(1)),
        );
        expect((yield* run).requests).toBe(0);
        yield* TestClock.adjust(Duration.millis(1));
        const pruned = yield* run;

        expect(pruned.requests).toBe(1);
        const left = yield* subjects;
        expect(left).not.toContain(heldOne.request.id);
        expect(left).toContain(routed.request.id);
        // The rest ages out at thirty days: the next run is then.
        expect(pruned.nextRunAt).toEqual(
          DateTime.addDuration(DateTime.makeUnsafe(start), Duration.days(30)),
        );
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "under a shorter retention, a held request goes with the rest",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(3));
        yield* receive({ held: true });
        yield* receive({ targets: [] });

        yield* TestClock.adjust(Duration.days(3));
        expect((yield* run).requests).toBe(2);
        expect((yield* rows).requests).toBe(0);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "an issue outlives the requests it counted: it keeps its counts, and its last failure reads as gone",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(1));
        const first = yield* receive();
        yield* attempt(first.deliveries[0]!, answered(503));
        const second = yield* receive();
        yield* attempt(second.deliveries[0]!, answered(503));
        const [issue] = (yield* (yield* Issues).list({ limit: 10 })).items;
        expect((yield* rows).issueDeliveries).toBe(2);

        yield* TestClock.adjust(Duration.days(1));
        expect((yield* run).requests).toBe(2);

        const after = yield* rows;
        expect(after.issues).toBe(1);
        expect(after.issueDeliveries).toBe(0);
        const kept = yield* (yield* Issues).get(issue!.id);
        expect(kept.state).toBe("open");
        expect(kept.attemptsFailed).toBe(2);
        expect(kept.deliveriesAffected).toBe(2);
        // The issue's own events are about the issue, and stay.
        expect(yield* subjects).toContain(issue!.id);
        const request = yield* Effect.exit(
          (yield* Requests).get(kept.last.requestId),
        );
        expect(Exit.isFailure(request)).toBe(true);

        // The next failure to the destination still counts in it.
        const third = yield* receive();
        yield* attempt(third.deliveries[0]!, answered(503));
        const counted = yield* (yield* Issues).get(issue!.id);
        expect(counted.attemptsFailed).toBe(3);
        expect(counted.deliveriesAffected).toBe(3);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a late report or a stray message for a delivery pruned changes nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(1));
        const received = yield* receive();
        const id = received.deliveries[0]!;
        yield* attempt(id, answered(200));
        yield* TestClock.adjust(Duration.days(1));
        yield* run;

        const use = yield* Deliveries;
        expect(Option.isNone(yield* use.claim(id))).toBe(true);
        const late = yield* Effect.flip(
          use.recordAttempt(
            {
              deliveryId: id,
              startedAt: yield* DateTime.now,
              durationMillis: 1,
              outcome: answered(200),
            },
            "dispatch",
          ),
        );
        expect(late._tag).toBe("DeliveryNotFound");
        expect((yield* rows).attempts).toBe(0);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a run prunes a batch at most, asks again soon, and then for the next to age out",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(1));
        for (let i = 0; i < Retention.batchSize + 20; i++) {
          yield* receive({ targets: [] });
        }
        yield* TestClock.adjust(Duration.hours(12));
        const newest = yield* receive({ targets: [] });
        yield* TestClock.adjust(Duration.hours(12));

        const first = yield* run;
        const now = yield* DateTime.now;
        expect(first.requests).toBe(Retention.batchSize);
        expect(first.nextRunAt).toEqual(
          DateTime.addDuration(now, Retention.again),
        );
        const second = yield* run;
        expect(second.requests).toBe(20);
        // The newest ages out twelve hours on.
        expect(second.nextRunAt).toEqual(
          DateTime.addDuration(newest.request.receivedAt, Duration.days(1)),
        );
        expect(yield* wakeupAt).toEqual(Option.some(now));

        yield* TestClock.adjust(Duration.hours(12));
        const last = yield* run;
        expect(last.requests).toBe(1);
        expect(last.nextRunAt).toBeNull();
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a batch is filled with held requests past seven days once the rest that aged out are in it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(30));
        // Held, and past the whole retention by the run: found as aged
        // out and as held alike.
        for (let i = 0; i < Retention.batchSize - 40; i++) {
          yield* receive({ held: true });
        }
        yield* TestClock.adjust(Duration.days(23));
        // Held, eight days old by the run: past a held request's seven.
        for (let i = 0; i < Retention.batchSize; i++) {
          yield* receive({ held: true });
        }
        yield* TestClock.adjust(Duration.days(8));

        const first = yield* run;
        expect(first.requests).toBe(Retention.batchSize);
        expect(first.nextRunAt).toEqual(
          DateTime.addDuration(yield* DateTime.now, Retention.again),
        );
        const second = yield* run;
        expect(second.requests).toBe(Retention.batchSize - 40);
        expect((yield* rows).requests).toBe(0);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a request stored long after it was received is still woken for, and goes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(3));
        // Received two minutes before it was stored, so before its
        // identifier was made.
        const receivedAt = DateTime.subtractDuration(
          DateTime.makeUnsafe(start),
          Duration.minutes(2),
        );
        yield* (yield* Requests).receive(
          receiveInput({ targets: [], receivedAt }),
        );
        // The moment it ages out.
        yield* TestClock.adjust(
          Duration.subtract(Duration.days(3), Duration.minutes(2)),
        );

        const first = yield* run;
        // Whether or not this run finds it, it is not left with no run to
        // come.
        if (first.requests === 0) {
          expect(first.nextRunAt).toEqual(
            DateTime.addDuration(yield* DateTime.now, Retention.atMostEvery),
          );
          yield* TestClock.adjust(Retention.atMostEvery);
          expect((yield* run).requests).toBe(1);
        }
        expect((yield* rows).requests).toBe(0);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("a paused environment is pruned all the same", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* keepFor(Duration.days(1));
      const received = yield* receive();
      yield* attempt(received.deliveries[0]!, answered(200));
      yield* (yield* Pauses).pause;
      yield* TestClock.adjust(Duration.days(2));

      expect((yield* run).requests).toBe(1);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a webhook stored asks to be woken when it ages out, a held one at seven days at most",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* keepFor(Duration.days(30));
        const wakeup = yield* TestRetentionWakeup;
        const received = yield* receive();
        expect(yield* Ref.get(wakeup.at)).toEqual(
          Option.some(
            DateTime.addDuration(
              received.request.receivedAt,
              Duration.days(30),
            ),
          ),
        );
        const heldOne = yield* receive({ held: true });
        expect(yield* Ref.get(wakeup.at)).toEqual(
          Option.some(
            DateTime.addDuration(heldOne.request.receivedAt, Duration.days(7)),
          ),
        );
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a webhook is stored and answered though its wake-up could not be asked for, and an instance that starts asks",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const wakeup = yield* TestRetentionWakeup;
        yield* keepFor(Duration.days(3));
        yield* Ref.set(wakeup.broken, true);

        // Held, so nothing else of its receipt asks for a wake-up.
        const received = yield* Effect.exit(receive({ held: true }));

        expect(Exit.isSuccess(received)).toBe(true);
        expect((yield* rows).requests).toBe(1);
        yield* Ref.set(wakeup.broken, false);
        yield* (yield* Pruning).schedule;
        expect(yield* wakeupAt).toEqual(
          Option.some(
            DateTime.addDuration(DateTime.makeUnsafe(start), Duration.days(3)),
          ),
        );
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "an instance that starts asks for what is stored: at once if something aged out, else when the oldest will",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const wakeup = yield* TestRetentionWakeup;
        const pruning = yield* Pruning;
        // Stored with no retention set, so nothing asked yet.
        yield* receive({ targets: [] });
        yield* keepFor(Duration.days(3));

        yield* pruning.schedule;
        expect(yield* Ref.get(wakeup.at)).toEqual(
          Option.some(
            DateTime.addDuration(DateTime.makeUnsafe(start), Duration.days(3)),
          ),
        );

        yield* Ref.set(wakeup.at, Option.none());
        yield* TestClock.adjust(Duration.days(4));
        yield* pruning.schedule;
        expect(yield* Ref.get(wakeup.at)).toEqual(
          Option.some(yield* DateTime.now),
        );
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "with no retention set, nothing is pruned and nothing is asked for",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const wakeup = yield* TestRetentionWakeup;
        yield* receive();
        yield* receive({ held: true });
        yield* TestClock.adjust(Duration.days(400));

        const pruned = yield* run;
        yield* (yield* Pruning).schedule;

        expect(pruned.requests).toBe(0);
        expect(pruned.nextRunAt).toBeNull();
        expect((yield* rows).requests).toBe(2);
        expect(yield* Ref.get(wakeup.asked)).toEqual([]);
      }).pipe(Effect.provide(NoRetries)),
  );
});

/** Tells the environment these days of history, refusing nothing. */
const tellDays = (historyDays: number | null) =>
  Effect.gen(function* () {
    const limiting = yield* Limiting;
    yield* limiting.tell(
      new Limits({ intake: Intake.open, historyDays }),
      yield* DateTime.now,
    );
  });

/** Which requests are stored, by identifier, oldest first. */
const kept = Effect.gen(function* () {
  const db = yield* Database;
  const stored = yield* db.select({ id: requests.id }).from(requests);
  return stored.map((row) => row.id as string).sort();
});

describe("Retention told by the terms", () => {
  it.effect(
    "the days told win over the deployment's, and told none, the deployment's apply",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        // The deployment keeps 30 days; a plan says 3.
        yield* keepFor(Duration.days(30));
        yield* tellDays(3);
        const old = yield* receive();
        yield* attempt(old.deliveries[0]!, answered(200));
        yield* TestClock.adjust(Duration.days(4));
        const newer = yield* receive();
        yield* attempt(newer.deliveries[0]!, answered(200));

        expect((yield* run).requests).toBe(1);
        expect(yield* kept).toEqual([newer.request.id]);

        // Told none (billing off): the deployment's 30 days again.
        yield* tellDays(null);
        yield* TestClock.adjust(Duration.days(4));
        expect((yield* run).requests).toBe(0);
        expect(yield* kept).toEqual([newer.request.id]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "days told where the deployment keeps everything prune, and a held request goes at the shorter of them and seven",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* tellDays(30);
        const heldOne = yield* receive({ held: true });
        const delivered = yield* receive();
        yield* attempt(delivered.deliveries[0]!, answered(200));
        yield* TestClock.adjust(Duration.days(8));

        expect((yield* run).requests).toBe(1);
        expect(yield* kept).toEqual([delivered.request.id]);
        expect(yield* kept).not.toContain(heldOne.request.id);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "told shorter days, pruning asks to run at once for what has aged out under them",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* tellDays(30);
        yield* receive({ targets: [] });
        expect(yield* wakeupAt).toEqual(
          Option.some(
            DateTime.addDuration(DateTime.makeUnsafe(start), Duration.days(30)),
          ),
        );
        yield* TestClock.adjust(Duration.days(5));

        yield* tellDays(3);

        expect(yield* wakeupAt).toEqual(Option.some(yield* DateTime.now));
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("the limits told again unchanged write nothing", () =>
    Effect.gen(function* () {
      const db = yield* Database;
      const changes = Effect.map(
        db.all<{ readonly n: number }>(sql`SELECT total_changes() AS n`),
        ([row]) => row!.n,
      );
      yield* tellDays(3);
      const before = yield* changes;
      yield* tellDays(3);
      expect(yield* changes).toBe(before);
      yield* tellDays(4);
      expect(yield* changes).toBe(before + 1);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "limits decided before the newest told are passed over, and later ones kept",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const limiting = yield* Limiting;
        const at = (minutes: number) =>
          DateTime.addDuration(
            DateTime.makeUnsafe(start),
            Duration.minutes(minutes),
          );
        const refusing = new Limits({
          intake: new Intake({
            refuseUntil: at(60 * 24),
            refuseHeldUntil: null,
          }),
          historyDays: 3,
        });
        const open = new Limits({ intake: Intake.open, historyDays: 3 });

        // A newer read refused; an older one, arriving after it, would not.
        yield* limiting.tell(refusing, at(2));
        yield* limiting.tell(open, at(1));
        expect(yield* limiting.current).toEqual(refusing);

        // A later read (a new period) is kept.
        yield* limiting.tell(open, at(3));
        expect(yield* limiting.current).toEqual(open);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a save whose pruning could not be asked for asks again when told the same",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* tellDays(30);
        yield* receive({ targets: [] });
        yield* TestClock.adjust(Duration.days(5));
        const wakeup = yield* TestRetentionWakeup;
        yield* Ref.set(wakeup.at, Option.none());

        yield* Ref.set(wakeup.broken, true);
        expect(Exit.isFailure(yield* Effect.exit(tellDays(3)))).toBe(true);
        expect(yield* wakeupAt).toEqual(Option.none());

        yield* Ref.set(wakeup.broken, false);
        yield* tellDays(3);
        expect(yield* wakeupAt).toEqual(Option.some(yield* DateTime.now));
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a save whose pruning could not be asked for asks again when told older limits, and keeps the newer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* tellDays(30);
        yield* receive({ targets: [] });
        yield* TestClock.adjust(Duration.days(5));
        const limiting = yield* Limiting;
        const wakeup = yield* TestRetentionWakeup;
        yield* Ref.set(wakeup.at, Option.none());
        const now = yield* DateTime.now;
        const three = new Limits({ intake: Intake.open, historyDays: 3 });

        yield* Ref.set(wakeup.broken, true);
        const told = yield* Effect.exit(limiting.tell(three, now));
        expect(Exit.isFailure(told)).toBe(true);
        expect(yield* wakeupAt).toEqual(Option.none());

        // An older read arrives next: passed over, but pruning is asked.
        yield* Ref.set(wakeup.broken, false);
        yield* limiting.tell(
          new Limits({ intake: Intake.open, historyDays: 30 }),
          DateTime.subtractDuration(now, Duration.minutes(1)),
        );
        expect(yield* wakeupAt).toEqual(Option.some(now));
        expect(yield* limiting.current).toEqual(three);
      }).pipe(Effect.provide(NoRetries)),
  );
});

describe("The storage ceiling", () => {
  /** Pruned for size past 10,000 bytes, with no retention set. */
  const Small = testLayerWith([], {}, { ceilingBytes: 10_000 });

  const size = Effect.service(TestStorageSize);

  it.effect(
    "past it, a webhook asks for a run, which prunes the oldest settled requests whatever the retention",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const first = yield* receive();
        yield* attempt(first.deliveries[0]!, answered(200));
        const pending = yield* receive();
        yield* (yield* Deliveries).claim(pending.deliveries[0]!);
        const last = yield* receive();
        yield* attempt(last.deliveries[0]!, answered(200));
        const pruning = yield* Pruning;
        const wakeup = yield* TestRetentionWakeup;

        // Under the ceiling: nothing asked.
        yield* Ref.set((yield* size).bytes, 9_000);
        yield* pruning.checkSize;
        expect(yield* wakeupAt).toEqual(Option.none());

        yield* Ref.set((yield* size).bytes, 20_000);
        yield* pruning.checkSize;
        expect(yield* wakeupAt).toEqual(Option.some(yield* DateTime.now));
        yield* Ref.set(wakeup.at, Option.none());
        const pruned = yield* run;

        // Everything settled went, though no retention is set; the
        // pending one stayed.
        expect(pruned.requests).toBe(2);
        expect(yield* kept).toEqual([pending.request.id]);
        // The size did not fall, so it does not run again on its own.
        expect(pruned.nextRunAt).toBeNull();
        expect(yield* wakeupAt).toEqual(Option.none());
      }).pipe(Effect.provide(Small)),
  );

  it.effect(
    "runs again soon while a whole batch makes it smaller and it is still past, oldest first",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const all: Array<string> = [];
        for (let i = 0; i < 2 * Retention.batchSize + 50; i++) {
          // Routed nowhere, so settled as it is stored.
          const received = yield* receive({ targets: [] });
          all.push(received.request.id);
          yield* TestClock.adjust(Duration.seconds(1));
        }
        // A hundred bytes a request: 25,000 bytes, then 15,000, then 5,000.
        yield* Ref.set((yield* size).perRequest, 100);

        const first = yield* run;
        expect(first.requests).toBe(Retention.batchSize);
        expect(first.nextRunAt).toEqual(
          DateTime.addDuration(yield* DateTime.now, Retention.again),
        );
        const second = yield* run;
        expect(second.requests).toBe(Retention.batchSize);
        // Under the ceiling now.
        expect(second.nextRunAt).toBeNull();
        expect(yield* kept).toEqual(all.slice(2 * Retention.batchSize).sort());
      }).pipe(Effect.provide(Small)),
  );

  it.effect(
    "what aged out brought it under the ceiling: nothing fresh is pruned for size",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* tellDays(3);
        for (let i = 0; i < 50; i++) {
          yield* receive({ targets: [] });
        }
        yield* TestClock.adjust(Duration.days(4));
        const fresh: Array<string> = [];
        for (let i = 0; i < 60; i++) {
          fresh.push((yield* receive({ targets: [] })).request.id);
        }
        // 11,000 bytes, past the ceiling; 6,000 once the old 50 go.
        yield* Ref.set((yield* size).perRequest, 100);

        const pruned = yield* run;

        expect(pruned.requests).toBe(50);
        expect(yield* kept).toEqual(fresh.sort());
      }).pipe(Effect.provide(Small)),
  );
});

it.effect(
  "a new object ignores an older refusal even after identical paid terms were reaffirmed",
  () =>
    Effect.gen(function* () {
      const paid = new Limits({ intake: Intake.open, historyDays: 30 });
      const limiting = yield* Limiting;
      yield* limiting.tell(paid, DateTime.makeUnsafe(100));
      yield* limiting.tell(paid, DateTime.makeUnsafe(300));
      const fresh = yield* Limiting.pipe(
        Effect.provide(Layer.fresh(Limiting.layer)),
        Effect.provide(Layer.fresh(LimitsRepositorySqlite.layer)),
      );
      yield* fresh.tell(
        new Limits({
          intake: new Intake({
            refuseUntil: DateTime.makeUnsafe(500),
            refuseHeldUntil: null,
          }),
          historyDays: 3,
        }),
        DateTime.makeUnsafe(200),
      );
      expect(yield* fresh.current).toEqual(paid);
    }).pipe(Effect.provide(NoRetries)),
);
