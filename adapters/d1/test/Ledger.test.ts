/**
 * The ledger's writes, run for real against SQLite in memory with the
 * Usage migrations applied: a batch recorded once or twice, out of order,
 * corrected down, across a day; what it notes of each report; who each
 * environment belongs to, however late that is known; what each object is
 * told is settled; and the reports that could not be recorded.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import { Settlement } from "@durablehooks/usage/domain/Settlement";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import {
  usageDaily,
  usageEnvironments,
  usageHourly,
  usageStorageDaily,
} from "../src/usageSchema.ts";
import {
  at,
  environment,
  range,
  report,
  TestOwners,
  UsageTestLayer,
} from "./usageSupport.ts";

const acme = environment(1);
const globex = environment(2);

const noon = "2026-11-30T12:00:00.000Z";
const one = "2026-11-30T13:00:00.000Z";

/** Every hourly row, in key order, as plain values. */
const hourly = Effect.gen(function* () {
  const db = yield* UsageDatabase;
  return yield* db
    .select()
    .from(usageHourly)
    .orderBy(
      asc(usageHourly.environmentId),
      asc(usageHourly.hour),
      asc(usageHourly.meter),
    );
}).pipe(Effect.orDie);

/** One environment's hourly rows for an hour, by meter: quantity and version. */
const hourOf = (environmentId: string, hour: string) =>
  Effect.map(hourly, (rows) =>
    Object.fromEntries(
      rows
        .filter(
          (row) =>
            row.environmentId === environmentId &&
            row.hour === DateTime.toEpochMillis(at(hour)),
        )
        .map((row) => [row.meter, [row.quantity, row.version]]),
    ),
  );

/** Every daily row, in key order. */
const daily = Effect.gen(function* () {
  const db = yield* UsageDatabase;
  return yield* db
    .select()
    .from(usageDaily)
    .orderBy(
      asc(usageDaily.environmentId),
      asc(usageDaily.day),
      asc(usageDaily.meter),
    );
}).pipe(Effect.orDie);

/** One environment's totals for a UTC day, by meter, from `usage_daily`. */
const dayOf = (environmentId: string, day: string) =>
  Effect.map(daily, (rows) =>
    Object.fromEntries(
      rows
        .filter(
          (row) =>
            row.environmentId === environmentId &&
            row.day === DateTime.toEpochMillis(at(day)),
        )
        .map((row) => [row.meter, row.quantity]),
    ),
  );

/** Every environment's row. */
const environments = Effect.gen(function* () {
  const db = yield* UsageDatabase;
  return yield* db
    .select()
    .from(usageEnvironments)
    .orderBy(asc(usageEnvironments.environmentId));
}).pipe(Effect.orDie);

const rowOf = (environmentId: string) =>
  Effect.map(environments, (rows) =>
    rows.find((row) => row.environmentId === environmentId),
  );

/** Everything the ledger holds. */
const everything = Effect.all({
  hourly,
  daily,
  environments,
  storage: Effect.gen(function* () {
    const db = yield* UsageDatabase;
    return yield* db.select().from(usageStorageDaily);
  }).pipe(Effect.orDie),
});

const millis = (iso: string) => DateTime.toEpochMillis(at(iso));

describe("Recording a batch", () => {
  it.effect("writes the hours, and the same batch again changes nothing", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(millis("2026-11-30T13:05:00Z"));
      const batch = [
        report(
          acme,
          [
            [noon, 4, { requests: 12, attempts: 13, delivered: 12 }],
            [one, 1, { requests: 1 }],
          ],
          { sentAt: "2026-11-30T13:04:00Z", storageBytes: 65_536 },
        ),
        report(globex, [[noon, 2, { requests: 3 }]]),
      ];

      yield* ledger.record(batch);
      const first = yield* everything;
      yield* TestClock.adjust("10 minutes");
      yield* ledger.record(batch);

      expect(yield* everything).toEqual(first);
      expect(yield* hourOf(acme, noon)).toEqual({
        requests: [12, 4],
        attempts: [13, 4],
        delivered: [12, 4],
      });
      expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
        requests: 13,
        attempts: 13,
        delivered: 12,
      });
      expect(
        first.hourly.every(
          (row) => row.updatedAt === millis("2026-11-30T13:05:00Z"),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "keeps the newest version of an hour, in whichever order they come",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const older = (id: typeof acme) =>
          report(id, [[noon, 3, { requests: 5 }]]);
        const newer = (id: typeof acme) =>
          report(id, [[noon, 5, { requests: 9 }]]);

        yield* ledger.record([older(acme)]);
        yield* ledger.record([newer(acme)]);
        yield* ledger.record([newer(globex)]);
        yield* ledger.record([older(globex)]);

        expect(yield* hourOf(acme, noon)).toEqual({ requests: [9, 5] });
        expect(yield* hourOf(globex, noon)).toEqual({ requests: [9, 5] });
        expect(yield* dayOf(globex, "2026-11-30T00:00:00Z")).toEqual({
          requests: 9,
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "keeps the newest version within one batch, whatever its order",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        yield* ledger.record([
          report(acme, [[noon, 5, { requests: 9 }]]),
          report(acme, [[noon, 3, { requests: 5, failed: 1 }]]),
          report(globex, [[noon, 3, { requests: 5, failed: 1 }]]),
          report(globex, [[noon, 5, { requests: 9 }]]),
        ]);

        expect(yield* hourOf(acme, noon)).toEqual({ requests: [9, 5] });
        expect(yield* hourOf(globex, noon)).toEqual({ requests: [9, 5] });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "takes a total corrected down by a newer version, to zero too",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        yield* ledger.record([
          report(acme, [[noon, 4, { requests: 10, failed: 2, attempts: 12 }]]),
        ]);
        // `failed` left out counted nothing; `attempts` is named as zero.
        yield* ledger.record([
          report(acme, [[noon, 5, { requests: 7, attempts: 0 }]]),
        ]);

        expect(yield* hourOf(acme, noon)).toEqual({
          requests: [7, 5],
          failed: [0, 5],
          attempts: [0, 5],
        });
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 7,
          failed: 0,
          attempts: 0,
        });
        // An older report of the hour, delivered late, puts nothing back.
        yield* ledger.record([
          report(acme, [[noon, 4, { requests: 10, failed: 2, attempts: 12 }]]),
        ]);
        expect(yield* hourOf(acme, noon)).toEqual({
          requests: [7, 5],
          failed: [0, 5],
          attempts: [0, 5],
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "Admin and Meter recording the same legacy final report preserve verified counts",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const measured = report(acme, [
          [noon, 4, { requests: 2, verified_receipts: 2 }],
        ]);
        const final = report(acme, [[noon, 5, { requests: 3 }]], {
          final: true,
        });
        yield* ledger.record([measured]);
        // Admin records the purge response directly. Meter records its queued copy.
        yield* ledger.record([final]);
        yield* ledger.record([final]);
        expect((yield* rowOf(acme))?.finalReportAt).toBe(millis(noon));
        expect(yield* hourOf(acme, noon)).toEqual({
          requests: [3, 5],
          verified_receipts: [2, 4],
        });
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 3,
          verified_receipts: 2,
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "an older producer cannot erase verified counts by omitting unsupported meters",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        yield* ledger.record([
          report(acme, [
            [
              noon,
              4,
              {
                requests: 2,
                verified_receipts: 2,
                verified_dispatches: 1,
                verified_recoveries: 1,
              },
            ],
          ]),
        ]);
        yield* ledger.record([report(acme, [[noon, 5, { requests: 3 }]])]);
        expect(yield* hourOf(acme, noon)).toEqual({
          requests: [3, 5],
          verified_receipts: [2, 4],
          verified_dispatches: [1, 4],
          verified_recoveries: [1, 4],
        });
        yield* ledger.record([
          report(acme, [
            [
              noon,
              6,
              {
                requests: 4,
                verified_receipts: 3,
                verified_dispatches: 2,
                verified_recoveries: 0,
              },
            ],
          ]),
        ]);
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 4,
          verified_receipts: 3,
          verified_dispatches: 2,
          verified_recoveries: 0,
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "queued verified totals survive rollback in either batch order or a later batch",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const queued = report(acme, [
          [
            noon,
            4,
            { requests: 4, verified_receipts: 2, verified_dispatches: 1 },
          ],
        ]);
        const legacy = report(acme, [[noon, 6, { requests: 6 }]]);
        const stale = report(acme, [
          [noon, 3, { requests: 3, verified_receipts: 1 }],
        ]);
        yield* ledger.record([
          legacy,
          queued,
          stale,
          report(globex, [
            [
              noon,
              4,
              { requests: 4, verified_receipts: 2, verified_dispatches: 1 },
            ],
          ]),
          report(globex, [[noon, 6, { requests: 6 }]]),
        ]);
        const expected = {
          requests: [6, 6],
          verified_receipts: [2, 4],
          verified_dispatches: [1, 4],
        };
        expect(yield* hourOf(acme, noon)).toEqual(expected);
        expect(yield* hourOf(globex, noon)).toEqual(expected);
        yield* ledger.record([
          report(acme, [
            [
              noon,
              5,
              { requests: 5, verified_receipts: 3, verified_recoveries: 0 },
            ],
          ]),
        ]);
        yield* ledger.record([
          queued,
          report(acme, [[noon, 4, { verified_recoveries: 1 }]]),
        ]);
        expect(yield* hourOf(acme, noon)).toEqual({
          ...expected,
          verified_receipts: [3, 5],
          verified_recoveries: [0, 5],
        });
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 6,
          verified_receipts: 3,
          verified_dispatches: 1,
          verified_recoveries: 0,
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect("stores no row for a zero, unless one is there", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* ledger.record([
        report(acme, [[noon, 1, { requests: 3, failed: 0, delivered: 0 }]]),
        report(globex, [[noon, 1, { requests: 0 }]]),
      ]);

      expect(yield* hourOf(acme, noon)).toEqual({ requests: [3, 1] });
      expect(yield* hourOf(globex, noon)).toEqual({});

      yield* ledger.record([report(acme, [[noon, 2, { requests: 0 }]])]);
      expect(yield* hourOf(acme, noon)).toEqual({ requests: [0, 2] });
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "stores a meter this code has never heard of, and reads it back",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const reads = yield* UsageReads;
        yield* ledger.record([
          report(acme, [[noon, 1, { requests: 2, outbound_messages: 4 }]]),
        ]);

        expect(yield* hourOf(acme, noon)).toEqual({
          requests: [2, 1],
          outbound_messages: [4, 1],
        });
        expect(
          yield* reads.totals(
            UsageScope.all,
            range("2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", "day"),
          ),
        ).toEqual({ requests: 2, outbound_messages: 4 });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "rolls hours up into their UTC day, recomputed and never added to",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const late = "2026-11-29T23:00:00.000Z";
        const early = "2026-11-30T00:00:00.000Z";
        yield* ledger.record([
          report(acme, [
            ["2026-11-29T22:00:00.000Z", 2, { requests: 1 }],
            [late, 2, { requests: 4 }],
            [early, 1, { requests: 6 }],
          ]),
        ]);

        expect(yield* dayOf(acme, "2026-11-29T00:00:00Z")).toEqual({
          requests: 5,
        });
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 6,
        });

        yield* ledger.record([report(acme, [[late, 3, { requests: 7 }]])]);
        yield* ledger.record([report(acme, [[late, 3, { requests: 7 }]])]);

        expect(yield* dayOf(acme, "2026-11-29T00:00:00Z")).toEqual({
          requests: 8,
        });
        expect(yield* dayOf(acme, "2026-11-30T00:00:00Z")).toEqual({
          requests: 6,
        });
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "notes when each environment reported, and its newest storage reading",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const db = yield* UsageDatabase;
        yield* ledger.record([
          report(acme, [[noon, 1, { requests: 1 }]], {
            sentAt: "2026-11-30T12:05:00Z",
            storageBytes: 4_000,
          }),
          report(acme, [[noon, 2, { requests: 2 }]], {
            sentAt: "2026-11-30T12:10:00Z",
            storageBytes: 3_000,
          }),
        ]);
        // Without a reading: the times move, the reading stays.
        yield* ledger.record([
          report(acme, [[noon, 3, { requests: 3 }]], {
            sentAt: "2026-11-30T12:20:00Z",
          }),
        ]);
        // An older report, with an older reading, arriving late.
        yield* ledger.record([
          report(acme, [[noon, 1, { requests: 1 }]], {
            sentAt: "2026-11-30T12:01:00Z",
            storageBytes: 9_000,
          }),
        ]);

        expect(yield* rowOf(acme)).toEqual({
          environmentId: acme,
          workspaceId: null,
          firstReportAt: millis("2026-11-30T12:01:00Z"),
          lastReportAt: millis("2026-11-30T12:20:00Z"),
          storageBytes: 3_000,
          storageReadAt: millis("2026-11-30T12:10:00Z"),
          finalReportAt: null,
        });
        // The day keeps its largest reading, whenever it arrived.
        expect(yield* db.select().from(usageStorageDaily)).toEqual([
          {
            environmentId: acme,
            day: millis("2026-11-30T00:00:00Z"),
            storageBytes: 9_000,
          },
        ]);
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect("notes an environment's final report", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* ledger.record([
        report(acme, [[noon, 4, { requests: 4 }]], {
          sentAt: "2026-11-30T12:30:00Z",
          final: true,
        }),
        report(acme, [[one, 1, { requests: 1 }]], {
          sentAt: "2026-11-30T12:30:00Z",
          final: true,
        }),
      ]);
      yield* ledger.record([
        report(globex, [[noon, 1, { requests: 1 }]], {
          sentAt: "2026-11-30T12:30:00Z",
        }),
      ]);

      expect((yield* rowOf(acme))?.finalReportAt).toBe(
        millis("2026-11-30T12:30:00Z"),
      );
      expect((yield* rowOf(globex))?.finalReportAt).toBeNull();
      expect(yield* hourOf(acme, one)).toEqual({ requests: [1, 1] });
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "answers each environment every hour it named, at the newest version it carried",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        yield* ledger.record([report(acme, [[noon, 7, { requests: 7 }]])]);

        const settled = yield* ledger.record([
          report(acme, [
            [noon, 3, { requests: 3 }],
            [one, 1, { requests: 1 }],
          ]),
          report(globex, [[noon, 2, { requests: 2 }]]),
          report(acme, [[noon, 5, { requests: 5 }]]),
        ]);

        expect(settled).toEqual([
          new Settlement({
            environmentId: acme,
            hours: [
              // The ledger holds 7: the 5 the report carried is safe to settle.
              new SettledHour({ hour: at(noon), version: 5 }),
              new SettledHour({ hour: at(one), version: 1 }),
            ],
          }),
          new Settlement({
            environmentId: globex,
            hours: [new SettledHour({ hour: at(noon), version: 2 })],
          }),
        ]);
        expect(yield* hourOf(acme, noon)).toEqual({ requests: [7, 7] });
        expect(yield* ledger.record([])).toEqual([]);
      }).pipe(Effect.provide(UsageTestLayer)),
  );
});

describe("Attributing an environment to its workspace", () => {
  it.effect(
    "asks the directory about an environment it has not seen, once it knows",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const test = yield* TestOwners;
        yield* Ref.set(test.owners, new Map([[globex, "org_globex"]]));

        yield* ledger.record([
          report(acme, [[noon, 1, { requests: 1 }]]),
          report(globex, [[noon, 1, { requests: 1 }]]),
        ]);
        yield* ledger.record([report(globex, [[noon, 2, { requests: 2 }]])]);

        expect(yield* Ref.get(test.asked)).toEqual([[acme, globex]]);
        expect((yield* rowOf(acme))?.workspaceId).toBeNull();
        expect((yield* rowOf(globex))?.workspaceId).toBe("org_globex");
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "attributes an environment first seen with no owner when one is known",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const reads = yield* UsageReads;
        const test = yield* TestOwners;
        const day = range(
          "2026-11-30T00:00:00Z",
          "2026-12-01T00:00:00Z",
          "day",
        );

        yield* ledger.record([report(acme, [[noon, 1, { requests: 4 }]])]);
        expect(yield* reads.totals(UsageScope.unattributed, day)).toEqual({
          requests: 4,
        });

        yield* Ref.set(test.owners, new Map([[acme, "org_acme"]]));
        yield* ledger.record([report(acme, [[one, 1, { requests: 1 }]])]);

        expect((yield* rowOf(acme))?.workspaceId).toBe("org_acme");
        // Every hour it had is the workspace's now, not only the new one.
        expect(
          yield* reads.totals(UsageScope.workspace("org_acme"), day),
        ).toEqual({ requests: 5 });
        expect(yield* reads.totals(UsageScope.unattributed, day)).toEqual({});
      }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect("never replaces a workspace with none", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const test = yield* TestOwners;
      yield* Ref.set(test.owners, new Map([[acme, "org_acme"]]));
      yield* ledger.record([report(acme, [[noon, 1, { requests: 1 }]])]);

      // Deleted from the directory since: it would answer null now.
      yield* Ref.set(test.owners, new Map());
      yield* ledger.record([report(acme, [[noon, 2, { requests: 2 }]])]);

      expect((yield* rowOf(acme))?.workspaceId).toBe("org_acme");
      expect(yield* Ref.get(test.asked)).toEqual([[acme]]);
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect("keeps a workspace stored ahead of a report, and asks no one", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const test = yield* TestOwners;
      yield* ledger.attribute(acme, "org_acme");
      yield* ledger.attribute(acme, "org_acme");

      yield* ledger.record([
        report(acme, [[noon, 1, { requests: 1 }]], { final: true }),
      ]);

      expect(yield* Ref.get(test.asked)).toEqual([]);
      expect(yield* rowOf(acme)).toEqual({
        environmentId: acme,
        workspaceId: "org_acme",
        firstReportAt: millis(noon),
        lastReportAt: millis(noon),
        storageBytes: null,
        storageReadAt: null,
        finalReportAt: millis(noon),
      });
    }).pipe(Effect.provide(UsageTestLayer)),
  );

  it.effect(
    "records the usage when the directory cannot answer, and asks again next time",
    () =>
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const test = yield* TestOwners;
        yield* Ref.set(test.owners, new Map([[acme, "org_acme"]]));
        yield* Ref.set(test.broken, true);

        yield* ledger.record([report(acme, [[noon, 1, { requests: 1 }]])]);
        expect((yield* rowOf(acme))?.workspaceId).toBeNull();
        expect(yield* hourOf(acme, noon)).toEqual({ requests: [1, 1] });

        yield* Ref.set(test.broken, false);
        yield* ledger.record([report(acme, [[noon, 1, { requests: 1 }]])]);
        expect((yield* rowOf(acme))?.workspaceId).toBe("org_acme");
      }).pipe(Effect.provide(UsageTestLayer)),
  );
});

describe("Dead letters", () => {
  it.effect("keeps each once, newest first, and counts them all", () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const reads = yield* UsageReads;
      yield* TestClock.setTime(millis("2026-11-30T12:00:00Z"));
      yield* ledger.deadLetter({
        id: "msg-1",
        environmentId: acme,
        reason: "the ledger was down",
        message: '{"environmentId":"…"}',
      });
      yield* TestClock.adjust("1 minute");
      yield* ledger.deadLetter({
        id: "msg-2",
        environmentId: null,
        reason: "not a report",
        message: "garbage",
      });
      yield* TestClock.adjust("1 minute");
      // The same message delivered again.
      yield* ledger.deadLetter({
        id: "msg-1",
        environmentId: acme,
        reason: "the ledger was down",
        message: '{"environmentId":"…"}',
      });

      const letters = yield* reads.deadLetters(1);
      expect(letters.total).toBe(2);
      expect(letters.recent.map((letter) => letter.id)).toEqual(["msg-2"]);
      expect(letters.recent[0]?.environmentId).toBeNull();
      expect(
        (yield* reads.deadLetters(10)).recent.map((letter) => [
          letter.id,
          DateTime.formatIso(letter.at),
        ]),
      ).toEqual([
        ["msg-2", "2026-11-30T12:01:00.000Z"],
        ["msg-1", "2026-11-30T12:00:00.000Z"],
      ]);
    }).pipe(Effect.provide(UsageTestLayer)),
  );
});
