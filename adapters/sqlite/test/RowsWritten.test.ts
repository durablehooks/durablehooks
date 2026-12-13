/**
 * The rows each path through an environment's database writes, pinned.
 *
 * docs/billing.md's prices rest on these numbers ("What it costs,
 * pinned"): Cloudflare bills a Durable Object's SQLite by rows written,
 * and counts every index entry a write changes as a row too. So each
 * path's rows changed (SQLite's `total_changes()`, a step at a time) are
 * pinned exactly, and so are the indexes on every table those paths write
 * (from `sqlite_master`). A change that writes one more row, or adds an
 * index to a table written on every webhook, fails here, and the prices
 * are worked out again before it merges.
 *
 * What this does not see: the object's key-value storage, where the
 * alarm's askers keep their times (`Alarm.ts`, one key when a time moves)
 * and the milestones their marks, which are rows written too, and few.
 */
import type { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { describe, expect } from "bun:test";
import { Cancels } from "@durablehooks/delivery/application/Cancels";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Limiting } from "@durablehooks/delivery/application/Limiting";
import { Pruning } from "@durablehooks/delivery/application/Pruning";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Duration, Effect, Random, DateTime, Option } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { usageHours } from "../src/schema.ts";
import { receiveInput, testLayerWith } from "./support.ts";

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

const start = Date.UTC(2026, 11, 1, 12, 0, 0);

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
    steps: [],
    verdict: { _tag: "Failed", reason: { _tag: "NoMatch" } },
  },
});

/** Retried once, after a second, with no jitter. */
const Layer = testLayerWith([Duration.seconds(1)]);
const noJitter = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Random.Random, {
    nextDoubleUnsafe: () => 0,
    nextIntUnsafe: () => 0,
  });

/** Rows changed since the connection opened. */
const totalChanges = Effect.gen(function* () {
  const db = yield* Database;
  const [row] = yield* db.all<{ readonly n: number }>(
    sql`SELECT total_changes() AS n`,
  );
  return row!.n;
});

/** The rows `effect` changes, with what it answers. */
const changes = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = yield* totalChanges;
    const value = yield* effect;
    return { value, rows: (yield* totalChanges) - before };
  });

const receive = (
  targets: ReadonlyArray<DeliveryTarget>,
  options: { readonly held?: boolean; readonly test?: boolean } = {},
) =>
  Effect.flatMap(Effect.service(Requests), (requests) =>
    requests.receive(
      receiveInput({
        targets,
        verification: options.held === true ? held : null,
        test: options.test === true,
      }),
    ),
  );

const claim = (id: DeliveryId) =>
  Effect.flatMap(Effect.service(Deliveries), (use) => use.claim(id));

const attempt = (
  id: DeliveryId,
  outcome: AttemptOutcome,
  claimId: ClaimId | undefined,
) =>
  Effect.gen(function* () {
    const use = yield* Deliveries;
    return yield* use
      .recordAttempt(
        {
          deliveryId: id,
          claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 42,
          outcome,
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** Received, then each delivery claimed and delivered, a step at a time. */
const deliveredTo = (targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.gen(function* () {
    const received = yield* changes(receive(targets));
    let claimed = 0;
    let attempted = 0;
    for (const id of received.value.deliveries) {
      const handout = yield* changes(claim(id));
      claimed += handout.rows;
      attempted += (yield* changes(
        attempt(id, answered(200), Option.getOrThrow(handout.value).claimId),
      )).rows;
    }
    return {
      receive: received.rows,
      claim: claimed,
      attempt: attempted,
      ids: received.value,
    };
  });

/** Each step's rows and their sum. */
const summed = <K extends string>(steps: Record<K, number>) => ({
  ...steps,
  total: Object.values<number>(steps).reduce((sum, rows) => sum + rows, 0),
});

describe("Rows written", () => {
  it.effect("a webhook to one destination, delivered at once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const { receive, claim, attempt } = yield* deliveredTo([billing]);
      // Received: the request, its delivery, two rows of the change log,
      // the chart's slot and the hour's usage. Delivered: the attempt, the
      // delivery settled, the change log, the chart, the hour's usage and
      // the destination's last attempt. The billable meter is a column of
      // the hour's row, so it adds none.
      expect(summed({ receive, claim, attempt })).toEqual({
        receive: 6,
        claim: 1,
        attempt: 6,
        total: 13,
      });
    }).pipe(Effect.provide(Layer)),
  );

  it.effect("a webhook to two destinations, both delivered at once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const { receive, claim, attempt } = yield* deliveredTo([billing, audit]);
      // A second destination adds its delivery and its row of the log at
      // receive, and a claim and an attempt's six.
      expect(summed({ receive, claim, attempt })).toEqual({
        receive: 8,
        claim: 2,
        attempt: 12,
        total: 22,
      });
    }).pipe(Effect.provide(Layer)),
  );

  it.effect(
    "a webhook to one destination, failed once and then delivered",
    () =>
      noJitter(
        Effect.gen(function* () {
          yield* TestClock.setTime(start);
          const received = yield* changes(receive([billing]));
          const id = received.value.deliveries[0]!;
          const firstClaim = yield* changes(claim(id));
          const failed = yield* changes(
            attempt(
              id,
              answered(503),
              Option.getOrThrow(firstClaim.value).claimId,
            ),
          );
          yield* TestClock.adjust("1 second");
          const secondClaim = yield* changes(claim(id));
          const deliveredRows = yield* changes(
            attempt(
              id,
              answered(200),
              Option.getOrThrow(secondClaim.value).claimId,
            ),
          );
          expect(
            summed({
              receive: received.rows,
              claim: firstClaim.rows,
              failed: failed.rows,
              claimAgain: secondClaim.rows,
              delivered: deliveredRows.rows,
            }),
          ).toEqual({
            receive: 6,
            claim: 1,
            // An issue opened, counting the delivery, and logged.
            failed: 9,
            claimAgain: 1,
            // The issue resolved, forgetting the delivery, and logged.
            delivered: 9,
            total: 26,
          });
        }),
      ).pipe(Effect.provide(Layer)),
  );

  it.effect("a held webhook", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const received = yield* changes(receive([billing], { held: true }));
      // The request, a row of the log, the chart and the hour's
      // `requests_rejected`: no delivery.
      expect(received.rows).toBe(4);
    }).pipe(Effect.provide(Layer)),
  );

  it.effect("a test event, delivered at once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const received = yield* changes(receive([billing], { test: true }));
      const id = received.value.deliveries[0]!;
      const claimed = yield* changes(claim(id));
      const attempted = yield* changes(
        attempt(id, answered(200), Option.getOrThrow(claimed.value).claimId),
      );
      expect(
        summed({
          receive: received.rows,
          claim: claimed.rows,
          attempt: attempted.rows,
        }),
        // No usage at receive: a test event's request is on no meter.
      ).toEqual({ receive: 5, claim: 1, attempt: 6, total: 12 });
    }).pipe(Effect.provide(Layer)),
  );

  it.effect("a delivered delivery replayed, and delivered again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const { ids } = yield* deliveredTo([billing]);
      const id = ids.deliveries[0]!;
      yield* TestClock.adjust("1 minute");
      const replayed = yield* changes(
        Effect.flatMap(Effect.service(Replays), (replays) =>
          replays.replay(id),
        ),
      );
      const claimed = yield* changes(claim(id));
      const attempted = yield* changes(
        attempt(id, answered(200), Option.getOrThrow(claimed.value).claimId),
      );
      expect(
        summed({
          replay: replayed.rows,
          claim: claimed.rows,
          attempt: attempted.rows,
        }),
        // Reopened and logged; then sent as any delivery.
      ).toEqual({ replay: 2, claim: 1, attempt: 6, total: 9 });
    }).pipe(Effect.provide(Layer)),
  );

  it.effect("a pending delivery cancelled by hand", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const received = yield* receive([billing]);
      const id = received.deliveries[0]!;
      const db = yield* Database;
      const meters = db
        .select({
          deliveries: usageHours.deliveries,
          billable: usageHours.billable,
        })
        .from(usageHours);
      const counted = yield* meters;
      const cancelled = yield* changes(
        Effect.flatMap(Effect.service(Cancels), (use) => use.cancel(id)),
      );
      // The delivery, and its row of the log. No meter counts a cancel:
      // its delivery was counted when it was created, on `deliveries` and
      // `billable`, and nothing is taken back.
      expect(cancelled.rows).toBe(2);
      expect(yield* meters).toEqual(counted);
      expect(counted).toEqual([{ deliveries: 1, billable: 1 }]);
    }).pipe(Effect.provide(Layer)),
  );

  it.effect(
    "a retention pass that deletes one delivered request, and nothing else",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* deliveredTo([billing]);
        yield* (yield* Limiting).tell(
          new Limits({ intake: Intake.open, historyDays: 3 }),
          yield* DateTime.now,
        );
        yield* TestClock.adjust("4 days");
        const pass = yield* changes((yield* Pruning).run);
        expect(pass.value.requests).toBe(1);
        // The request, its delivery, its attempt and three rows of the log.
        // The charts' slots are counts, which retention never deletes
        // (docs/definition.md, "Retention"). The limits row was written
        // when told.
        expect(pass.rows).toBe(6);
      }).pipe(Effect.provide(Layer)),
  );

  it.effect("the indexes on every table those paths write", () =>
    Effect.gen(function* () {
      const db = yield* Database;
      const indexes = yield* db.all<{
        readonly table: string;
        readonly index: string;
      }>(sql`
        SELECT tbl_name AS "table", name AS "index" FROM sqlite_master
        WHERE type = 'index'
          AND tbl_name IN (
            'requests', 'deliveries', 'attempts', 'change_log',
            'request_stats', 'delivery_stats', 'usage_hours', 'issues',
            'issue_deliveries', 'destination_attempts', 'limits'
          )
        ORDER BY tbl_name, name
      `);
      const byTable: Record<string, Array<string>> = {};
      for (const { table, index } of indexes) {
        (byTable[table] ??= []).push(index);
      }
      expect(byTable).toEqual({
        attempts: ["attempts_delivery_id", "sqlite_autoindex_attempts_1"],
        change_log: ["change_log_subject_id"],
        deliveries: [
          // Partial, on cancelled deliveries alone: written by a cancel and
          // by nothing else here (#70).
          "deliveries_cancelled_id",
          "deliveries_destination_id",
          // Partial, on failed deliveries alone, as the next two: an entry
          // in each when a delivery fails for good, and taken out when a
          // replay reopens it or retention deletes it. A delivery
          // delivered, first time or on a retry, is in none.
          "deliveries_failed_completed_at",
          "deliveries_failed_id",
          "deliveries_failed_request_id",
          "deliveries_pending_due_at",
          "deliveries_pending_listen_id",
          "deliveries_request_id",
          "sqlite_autoindex_deliveries_1",
        ],
        delivery_stats: ["sqlite_autoindex_delivery_stats_1"],
        destination_attempts: ["sqlite_autoindex_destination_attempts_1"],
        issue_deliveries: ["sqlite_autoindex_issue_deliveries_1"],
        issues: [
          "issues_live_destination",
          "issues_live_id",
          "issues_state_id",
          "sqlite_autoindex_issues_1",
        ],
        request_stats: ["sqlite_autoindex_request_stats_1"],
        requests: [
          "requests_failed_verification",
          "requests_failed_verification_source",
          "requests_held",
          "requests_held_source",
          "requests_publish_key",
          "requests_source_id",
          "requests_unrouted",
          "sqlite_autoindex_requests_1",
        ],
        usage_hours: ["usage_hours_unsettled"],
      });
    }).pipe(Effect.provide(Layer)),
  );
});
