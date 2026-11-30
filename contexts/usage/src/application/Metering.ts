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
     * Run on the wake-up. Sends one report if any hour needs it (counted
     * since it was last sent, or unsettled and the wait to send again is
     * over), and asks to be woken for what is left: at once if hours
     * counted since did not fit, after the wait to send again if hours are
     * waiting for the ledger, never if nothing is. A report that cannot be
     * sent is logged and asks to be woken after the flush interval.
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
        const limit = policy.maxHoursPerReport;
        const unsettled = yield* repository.unsettled({
          limit,
          after: undefined,
        });
        if (unsettled.length === 0) {
          return new Reported({ sent: [], refused: false, nextWakeAt: null });
        }
        const state = yield* repository.flushState;
        const hours = FlushSchedule.toSend({
          unsettled,
          unsent: yield* repository.unsent(limit),
          resendIsDue: FlushSchedule.resendIsDue(policy, state, now),
        });
        if (hours.length === 0) {
          // Everything unsettled was sent, and the wait is not over.
          const at = FlushSchedule.resendAt(policy, state) ?? now;
          return new Reported({
            sent: [],
            refused: false,
            nextWakeAt: yield* wakeAt(at),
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
        // Hours counted since they were last sent that did not fit go at
        // once; otherwise the next wake-up is to send again what the ledger
        // has not confirmed by then.
        const left = yield* repository.unsent(1);
        const after = yield* repository.flushState;
        const next =
          left.length > 0
            ? DateTime.addDuration(now, FlushSchedule.soon)
            : DateTime.addDuration(
                now,
                FlushSchedule.resendWait(policy, after.unconfirmedSends),
              );
        return new Reported({
          sent: hours.map((row) => row.hour),
          refused: false,
          nextWakeAt: yield* wakeAt(next),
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
        const unsettled = yield* repository.unsettled({
          limit: 1,
          after: undefined,
        });
        if (unsettled.length === 0) {
          return;
        }
        // Hours counted and not sent: within the flush interval, as a
        // count asks. Not at once, or every instance that starts with
        // something counted would report, whatever the interval says.
        if ((yield* repository.unsent(1)).length > 0) {
          yield* wakeup.noLaterThan(DateTime.addDuration(now, policy.interval));
        }
        // Hours sent and waiting for the ledger: when the wait to send
        // again ends. With no report unconfirmed, every unsettled hour is
        // unsent, and asked for above.
        const state = yield* repository.flushState;
        const resend = FlushSchedule.resendAt(policy, state);
        if (state.unconfirmedSends > 0 && resend !== null) {
          yield* wakeup.noLaterThan(DateTime.max(resend, now));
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
