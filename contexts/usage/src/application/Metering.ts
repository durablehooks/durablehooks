/**
 * The object's side of usage: when to report what it counted, what a
 * report holds, and what the ledger's confirmation changes.
 *
 * Counting itself happens elsewhere, in the transaction that stores what is
 * counted (`MeterRepository` says why). Here a count only asks to be woken
 * within the flush interval. On the wake-up, the hours that need it are
 * sent as one report, and the environment asks to be woken again, to send
 * whatever the ledger has not confirmed by then. The ledger's confirmation
 * (`settle`) is what ends that, never the queue taking a report.
 *
 * Nothing here may fail the alarm it runs on for a report that could not
 * be sent: Cloudflare retries an alarm that throws only six times. A
 * refusal is logged, changes nothing, and asks to be woken again.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import * as FlushSchedule from "../domain/FlushSchedule.ts";
import type { MeterHour } from "../domain/MeterHour.ts";
import { SettledHour } from "../domain/SettledHour.ts";
import { UsageReport } from "../domain/UsageReport.ts";
import { FlushPolicy } from "./FlushPolicy.ts";
import { MeterRepository } from "./MeterRepository.ts";
import { StorageSize } from "./StorageSize.ts";
import { UsageReports } from "./UsageReports.ts";
import { UsageWakeup } from "./UsageWakeup.ts";

/** What one wake-up of `report` did. */
export class Reported extends Schema.Class<Reported>(
  "@durablehooks/usage/Reported",
)({
  /** The hours the report held, oldest first. Empty if none was sent. */
  sent: Schema.Array(Schema.DateTimeUtc),
  /** A report was due, and could not be sent. */
  refused: Schema.Boolean,
  /** When metering asked to be woken next. Null if nothing is unsettled. */
  nextWakeAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

export class Metering extends Context.Service<
  Metering,
  {
    /**
     * Something was just counted: asks to be woken no later than the flush
     * interval from now. Reads nothing, as it follows every webhook.
     */
    readonly counted: Effect.Effect<void>;

    /**
     * Run on the wake-up. Sends one report of the oldest hours that need
     * it (counted since they were last sent, or waiting for the ledger and
     * last sent a whole wait ago), and asks to be woken for what is left:
     * at once if more need it than fitted, when the first hour waiting for
     * the ledger is due to go again, never if none is. Each hour's wait
     * runs from its own last send, so newer hours never put an older one
     * off. A report that cannot be sent is logged and asks to be woken
     * after the flush interval.
     */
    readonly report: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Reported, PersistenceError>;

    /**
     * The ledger holds these hours at these versions. A count added to one
     * since leaves it unsettled, and it is reported again.
     */
    readonly settle: (
      hours: ReadonlyArray<SettledHour>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Asks for the wake-up `report` would want now, without sending. The
     * host calls this when an instance starts, so a wake-up that was lost
     * is set again, and hours an earlier instance counted (or a migration
     * filled in) are reported.
     */
    readonly schedule: Effect.Effect<void, PersistenceError>;

    /**
     * The newest hours of the meter, newest first, with where each stands
     * with the ledger. Changes nothing: for a reader, not for reporting.
     */
    readonly recent: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MeterHour>, PersistenceError>;

    /**
     * Every unsettled hour, as reports marked `final`, each no larger than
     * a report may be. Changes nothing: for an environment about to be
     * deleted, whose host keeps these and sends them itself.
     */
    readonly final: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<UsageReport>, PersistenceError>;
  }
>()("@durablehooks/usage/application/Metering") {
  static readonly layer = Layer.effect(
    Metering,
    Effect.gen(function* () {
      const repository = yield* MeterRepository;
      const reports = yield* UsageReports;
      const wakeup = yield* UsageWakeup;
      const storage = yield* StorageSize;
      const policy = yield* FlushPolicy;

      const versions = (hours: ReadonlyArray<MeterHour>) =>
        hours.map(
          (row) => new SettledHour({ hour: row.hour, version: row.version }),
        );

      /** Asks to be woken at `at`, and answers it. */
      const wakeAt = (at: DateTime.Utc) =>
        Effect.as(wakeup.noLaterThan(at), at);

      const counted = Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* wakeup.noLaterThan(DateTime.addDuration(now, policy.interval));
      }).pipe(Effect.withSpan("Metering.counted"));

      const report = Effect.fn("Metering.report")(function* (
        environmentId: EnvironmentId,
      ) {
        const now = yield* DateTime.now;
        const state = yield* repository.flushState;
        const hours = yield* repository.due({
          limit: policy.maxHoursPerReport,
          sentNoLaterThan: FlushSchedule.resendCutoff(policy, state, now),
        });
        if (hours.length === 0) {
          // Nothing counted since it was sent, and every hour waiting for
          // the ledger was sent too recently to go again: wake when the
          // first of their waits ends. Nothing waiting, nothing unsettled.
          const oldest = yield* repository.oldestWaiting;
          return new Reported({
            sent: [],
            refused: false,
            nextWakeAt:
              oldest === null
                ? null
                : yield* wakeAt(FlushSchedule.resendAt(policy, state, oldest)),
          });
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.usage.hours": hours.length,
        });

        const sent = yield* reports
          .send([
            new UsageReport({
              environmentId,
              sentAt: now,
              hours: hours.map((row) => row.totals),
              storageBytes: yield* storage.bytes,
              final: false,
            }),
          ])
          .pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logError("could not send a usage report", error).pipe(
                Effect.as(false),
              ),
            ),
          );
        if (!sent) {
          return new Reported({
            sent: [],
            refused: true,
            nextWakeAt: yield* wakeAt(
              DateTime.addDuration(now, policy.interval),
            ),
          });
        }

        yield* repository.recordSent(versions(hours), now);
        // Hours that need sending and did not fit go at once; otherwise
        // the next wake-up is when the first wait of an hour sent and not
        // confirmed by then ends.
        const after = yield* repository.flushState;
        const more = yield* repository.due({
          limit: 1,
          sentNoLaterThan: FlushSchedule.resendCutoff(policy, after, now),
        });
        const oldest = yield* repository.oldestWaiting;
        const next =
          more.length > 0
            ? DateTime.addDuration(now, FlushSchedule.soon)
            : oldest === null
              ? null
              : FlushSchedule.resendAt(policy, after, oldest);
        return new Reported({
          sent: hours.map((row) => row.hour),
          refused: false,
          nextWakeAt: next === null ? null : yield* wakeAt(next),
        });
      });

      const settle = Effect.fn("Metering.settle")(function* (
        hours: ReadonlyArray<SettledHour>,
      ) {
        if (hours.length === 0) {
          return;
        }
        yield* repository.settle(hours);
      });

      const schedule = Effect.gen(function* () {
        const now = yield* DateTime.now;
        // Hours counted and not sent: within the flush interval, as a
        // count asks. Not at once, or every instance that starts with
        // something counted would report, whatever the interval says.
        if ((yield* repository.unsent(1)).length > 0) {
          yield* wakeup.noLaterThan(DateTime.addDuration(now, policy.interval));
        }
        // Hours sent and waiting for the ledger: when the first of their
        // waits to be sent again ends, or now if it has.
        const oldest = yield* repository.oldestWaiting;
        if (oldest !== null) {
          const state = yield* repository.flushState;
          yield* wakeup.noLaterThan(
            DateTime.max(FlushSchedule.resendAt(policy, state, oldest), now),
          );
        }
      }).pipe(Effect.withSpan("Metering.schedule"));

      const final = Effect.fn("Metering.final")(function* (
        environmentId: EnvironmentId,
      ) {
        const now = yield* DateTime.now;
        const limit = policy.maxHoursPerReport;
        const all: Array<UsageReport> = [];
        let after: DateTime.Utc | undefined;
        while (true) {
          const page = yield* repository.unsettled({ limit, after });
          const last = page.at(-1);
          if (last === undefined) {
            break;
          }
          all.push(
            new UsageReport({
              environmentId,
              sentAt: now,
              hours: page.map((row) => row.totals),
              // What it holds is about to be emptied: a reading of it now
              // would be the size of something that is gone.
              storageBytes: null,
              final: true,
            }),
          );
          if (page.length < limit) {
            break;
          }
          after = last.hour;
        }
        return all;
      });

      return Metering.of({
        counted,
        report,
        settle,
        schedule,
        recent: repository.recent,
        final,
      });
    }),
  );
}
