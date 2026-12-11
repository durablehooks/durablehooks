/**
 * What the meter does with a batch: a message that is not a report is kept
 * as a dead letter and acknowledged, the rest are recorded together, and
 * each environment is told what the ledger holds; a record that fails
 * fails the batch, a settle that fails does not, and a deleted environment
 * is passed over; each is settled with its terms, and without any when
 * they cannot be worked out. And off the dead-letter queue, each message
 * is kept.
 */
import { describe, expect } from "bun:test";
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import { Terms } from "@durablehooks/environment/Terms";
import { UsageReportMessage } from "@durablehooks/environment/UsageReportQueueResource";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import { Settlement } from "@durablehooks/usage/domain/Settlement";
import {
  HourTotals,
  UsageReport,
} from "@durablehooks/usage/domain/UsageReport";
import { DateTime, Effect, Exit, Schema } from "effect";
import * as Batches from "../src/Batches.ts";

const acme = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T1");
const globex = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T2");
const hour = DateTime.makeUnsafe("2026-11-30T12:00:00Z");

const reportOf = (environmentId: EnvironmentId, requests: number) =>
  new UsageReport({
    environmentId,
    sentAt: DateTime.makeUnsafe("2026-11-30T12:05:00Z"),
    hours: [new HourTotals({ hour, version: requests, meters: { requests } })],
    storageBytes: 4096,
    final: false,
  });

const settlementOf = (environmentId: EnvironmentId, version: number) =>
  new Settlement({
    environmentId,
    hours: [new SettledHour({ hour, version })],
  });

const encode = Schema.encodeSync(UsageReportMessage);

/** What the test's ledger and environments were asked, in order. */
interface Seen {
  readonly recorded: Array<ReadonlyArray<UsageReport>>;
  readonly letters: Array<Batches.Letter>;
  readonly settled: Array<Settlement>;
  /** The terms each settle carried, by environment. */
  readonly terms: Map<EnvironmentId, Terms | undefined>;
  readonly acked: Array<string>;
}

/**
 * The meter with a ledger that records with `record` and environments
 * that answer a settle with `settle`, and what each was asked.
 */
const meter = (
  options: {
    readonly record?: (
      reports: ReadonlyArray<UsageReport>,
    ) => Effect.Effect<ReadonlyArray<Settlement>, PersistenceError>;
    readonly settle?: (
      settlement: Settlement,
    ) => Effect.Effect<void, EnvironmentGone | EnvironmentUnreachable>;
    readonly terms?: (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<ReadonlyMap<EnvironmentId, Terms>, PersistenceError>;
  } = {},
) => {
  const seen: Seen = {
    recorded: [],
    letters: [],
    settled: [],
    terms: new Map(),
    acked: [],
  };
  const batches = Batches.make({
    record: (reports) =>
      Effect.sync(() => seen.recorded.push(reports)).pipe(
        Effect.andThen(
          options.record?.(reports) ??
            Effect.succeed(
              reports.map((report) =>
                settlementOf(
                  report.environmentId,
                  report.hours[0]?.version ?? 1,
                ),
              ),
            ),
        ),
      ),
    deadLetter: (letter) => Effect.sync(() => seen.letters.push(letter)),
    terms:
      options.terms ??
      ((environmentIds) =>
        Effect.succeed(
          new Map(
            environmentIds.map((id) => [
              id,
              Terms.none(DateTime.makeUnsafe(0)),
            ]),
          ),
        )),
    settle: (settlement, terms) =>
      Effect.sync(() => {
        seen.settled.push(settlement);
        seen.terms.set(settlement.environmentId, terms);
      }).pipe(Effect.andThen(options.settle?.(settlement) ?? Effect.void)),
  });
  const message = (id: string, body: unknown): Batches.Message => ({
    id,
    body,
    ack: () => seen.acked.push(id),
  });
  return { batches, seen, message };
};

describe("Batches.reports", () => {
  it.effect(
    "keeps a message that is not a report as a dead letter, acks it, and records the rest",
    () =>
      Effect.gen(function* () {
        const { batches, seen, message } = meter();

        yield* batches.reports([
          message("m1", encode(reportOf(acme, 2))),
          message("m2", { environmentId: globex, hours: "not hours" }),
          message("m3", "not even an object"),
          message("m4", encode(reportOf(globex, 5))),
        ]);

        expect(seen.recorded).toEqual([
          [reportOf(acme, 2), reportOf(globex, 5)],
        ]);
        expect(seen.acked).toEqual(["m2", "m3"]);
        expect(
          seen.letters.map(({ id, environmentId, message }) => ({
            id,
            environmentId,
            message,
          })),
        ).toEqual([
          {
            id: "m2",
            environmentId: globex,
            message: JSON.stringify({
              environmentId: globex,
              hours: "not hours",
            }),
          },
          { id: "m3", environmentId: null, message: "not even an object" },
        ]);
        for (const letter of seen.letters) {
          expect(letter.reason).toMatch(/^not a usage report: /);
        }
        expect(seen.settled).toEqual([
          settlementOf(acme, 2),
          settlementOf(globex, 5),
        ]);
      }),
  );

  it.effect(
    "fails the batch when the ledger cannot record it, and tells no one",
    () =>
      Effect.gen(function* () {
        const { batches, seen, message } = meter({
          record: () =>
            Effect.fail(
              new PersistenceError({
                operation: "LedgerRepository.writeHours",
                cause: "the ledger is down",
              }),
            ),
        });

        const exit = yield* Effect.exit(
          batches.reports([
            message("m1", encode(reportOf(acme, 2))),
            message("m2", 42),
          ]),
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(seen.settled).toEqual([]);
        // The bad message is kept and acknowledged before the record: the
        // queue sends only the good one round again.
        expect(seen.acked).toEqual(["m2"]);
        expect(seen.letters.map((letter) => letter.id)).toEqual(["m2"]);
      }),
  );

  it.effect(
    "a settle that fails, or fails as a defect, is logged and the batch still succeeds",
    () =>
      Effect.gen(function* () {
        const { batches, seen, message } = meter({
          settle: (settlement) =>
            settlement.environmentId === acme
              ? Effect.fail(
                  new EnvironmentUnreachable({
                    environmentId: acme,
                    cause: new Error("Network connection lost."),
                  }),
                )
              : Effect.die(new Error("a bug")),
        });

        const exit = yield* Effect.exit(
          batches.reports([
            message("m1", encode(reportOf(acme, 2))),
            message("m2", encode(reportOf(globex, 3))),
          ]),
        );

        expect(exit).toEqual(Exit.void);
        expect(seen.settled.map((s) => s.environmentId)).toEqual([
          acme,
          globex,
        ]);
      }),
  );

  it.effect("passes over an environment that was deleted", () =>
    Effect.gen(function* () {
      const { batches, seen, message } = meter({
        settle: (settlement) =>
          settlement.environmentId === acme
            ? Effect.fail(new EnvironmentGone({}))
            : Effect.void,
      });

      const exit = yield* Effect.exit(
        batches.reports([
          message("m1", encode(reportOf(acme, 2))),
          message("m2", encode(reportOf(globex, 3))),
        ]),
      );

      expect(exit).toEqual(Exit.void);
      expect(seen.settled.map((s) => s.environmentId)).toEqual([acme, globex]);
      expect(seen.letters).toEqual([]);
    }),
  );

  it.effect("settles each environment with its terms", () =>
    Effect.gen(function* () {
      const refused = new Terms({
        historyDays: 3,
        refuseUntil: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
        refuseHeldUntil: null,
        decidedAt: DateTime.makeUnsafe("2026-11-20T00:00:00Z"),
      });
      const asked: Array<ReadonlyArray<EnvironmentId>> = [];
      const { batches, seen, message } = meter({
        terms: (environmentIds) =>
          Effect.sync(() => {
            asked.push(environmentIds);
            // Globex is left out: it is settled without terms.
            return new Map([[acme, refused]]);
          }),
      });

      yield* batches.reports([
        message("m1", encode(reportOf(acme, 2))),
        message("m2", encode(reportOf(globex, 3))),
      ]);

      expect(asked).toEqual([[acme, globex]]);
      expect([...seen.terms.entries()]).toEqual([
        [acme, refused],
        [globex, undefined],
      ]);
    }),
  );

  it.effect(
    "terms that cannot be worked out leave the batch whole, settled without terms",
    () =>
      Effect.gen(function* () {
        const { batches, seen, message } = meter({
          terms: () =>
            Effect.fail(
              new PersistenceError({
                operation: "WorkspacePlanRepository.plansOf",
                cause: "the control database is down",
              }),
            ),
        });

        const exit = yield* Effect.exit(
          batches.reports([
            message("m1", encode(reportOf(acme, 2))),
            message("m2", encode(reportOf(globex, 3))),
          ]),
        );

        expect(exit).toEqual(Exit.void);
        expect(seen.settled).toEqual([
          settlementOf(acme, 2),
          settlementOf(globex, 3),
        ]);
        expect([...seen.terms.values()]).toEqual([undefined, undefined]);
      }),
  );

  it.effect("a batch of nothing but bad messages records nothing", () =>
    Effect.gen(function* () {
      const { batches, seen, message } = meter();

      yield* batches.reports([message("m1", null)]);

      expect(seen.letters.map((letter) => letter.id)).toEqual(["m1"]);
      expect(seen.recorded).toEqual([]);
      expect(seen.settled).toEqual([]);
    }),
  );
});

describe("Batches.deadLetters", () => {
  it.effect("keeps every message, with the environment it names", () =>
    Effect.gen(function* () {
      const { batches, seen, message } = meter();

      yield* batches.deadLetters([
        message("d1", encode(reportOf(acme, 2))),
        message("d2", { nothing: true }),
      ]);

      expect(
        seen.letters.map(({ id, environmentId, message }) => ({
          id,
          environmentId,
          message,
        })),
      ).toEqual([
        {
          id: "d1",
          environmentId: acme,
          message: JSON.stringify(encode(reportOf(acme, 2))),
        },
        { id: "d2", environmentId: null, message: '{"nothing":true}' },
      ]);
      for (const letter of seen.letters) {
        expect(letter.reason).toMatch(/gave up on it/);
      }
      expect(seen.recorded).toEqual([]);
      // The queue acknowledges a batch that succeeds: nothing is acked one
      // by one here.
      expect(seen.acked).toEqual([]);
    }),
  );

  it.effect("fails the batch when a dead letter cannot be kept", () =>
    Effect.gen(function* () {
      const batches = Batches.make({
        record: () => Effect.succeed([]),
        terms: () => Effect.succeed(new Map()),
        deadLetter: () =>
          Effect.fail(
            new PersistenceError({
              operation: "LedgerRepository.addDeadLetter",
              cause: "the ledger is down",
            }),
          ),
        settle: () => Effect.void,
      });

      const exit = yield* Effect.exit(
        batches.deadLetters([{ id: "d1", body: {}, ack: () => undefined }]),
      );

      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
