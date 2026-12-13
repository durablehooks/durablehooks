/**
 * A batch of reports, as the ledger writes it: worked out here, with no
 * storage, so the statements that write it each get exactly their part.
 *
 * Several reports in one batch may name the same environment and hour
 * (one sent again, and one sent after it): only the highest version of
 * each goes on, except verified counters keep their newest explicit
 * reading across producer rollbacks. This matches recording each report
 * separately. The days the batch touches are the ones
 * rolled up again. Each environment's reports are noted once, with the
 * first and last time it sent, its newest storage reading, and when its
 * final report was sent, if one was. And each environment is told every
 * hour its reports named, at the highest version they carried: the ledger
 * holds that version or a newer one, so the object may settle the hour up
 * to it.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Schema } from "effect";
import * as Day from "./Day.ts";
import { MeterCount, MeterTotals, verifiedMeters } from "./Meter.ts";
import { SettledHour } from "./SettledHour.ts";
import { Settlement } from "./Settlement.ts";
import { type UsageReport, Version } from "./UsageReport.ts";

/** One hour of one environment, at the version that goes on. */
export class HourWrite extends Schema.Class<HourWrite>(
  "@durablehooks/usage/HourWrite",
)({
  environmentId: EnvironmentId,
  hour: Schema.DateTimeUtc,
  version: Version,
  meters: MeterTotals,
  verifiedVersions: Schema.Record(Schema.String, Version),
}) {}

/** One UTC day of one environment, to be rolled up again from its hours. */
export class DayKey extends Schema.Class<DayKey>("@durablehooks/usage/DayKey")({
  environmentId: EnvironmentId,
  day: Schema.DateTimeUtc,
}) {}

/** A reading of an environment's database size, and when it was taken. */
export class StorageReading extends Schema.Class<StorageReading>(
  "@durablehooks/usage/StorageReading",
)({
  bytes: MeterCount,
  readAt: Schema.DateTimeUtc,
}) {}

/** What one environment's reports in the batch say of it, beside its hours. */
export class ReportNote extends Schema.Class<ReportNote>(
  "@durablehooks/usage/ReportNote",
)({
  environmentId: EnvironmentId,
  /** When the earliest of its reports was sent. */
  firstSentAt: Schema.DateTimeUtc,
  /** When the latest was sent. */
  lastSentAt: Schema.DateTimeUtc,
  /** The newest reading among them, if any carried one. */
  storage: Schema.NullOr(StorageReading),
  /** When the earliest final report among them was sent, if any was one. */
  finalAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** The largest storage reading of one environment on one UTC day. */
export class StorageDay extends Schema.Class<StorageDay>(
  "@durablehooks/usage/StorageDay",
)({
  environmentId: EnvironmentId,
  day: Schema.DateTimeUtc,
  bytes: MeterCount,
}) {}

const millis = DateTime.toEpochMillis;

/** Values of a map, by their keys in order. */
const sortedValues = <A>(map: ReadonlyMap<string, A>): Array<A> =>
  [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value);

/** A key that sorts by environment, then by time. */
const keyOf = (environmentId: string, time: number) =>
  `${environmentId}|${String(time).padStart(16, "0")}`;

export class LedgerBatch extends Schema.Class<LedgerBatch>(
  "@durablehooks/usage/LedgerBatch",
)({
  /** Every environment the batch names, in order. */
  environmentIds: Schema.Array(EnvironmentId),
  /** One per environment and hour, at the highest version in the batch. */
  hours: Schema.Array(HourWrite),
  /** Every environment and day those hours fall in. */
  days: Schema.Array(DayKey),
  /** One per environment. */
  notes: Schema.Array(ReportNote),
  /** One per environment and day a reading was taken on. */
  storageDays: Schema.Array(StorageDay),
  /** What to tell each environment once the batch is written. */
  settlements: Schema.Array(Settlement),
}) {
  /** The batch a list of reports makes. Nothing for no reports. */
  static of(reports: ReadonlyArray<UsageReport>): LedgerBatch {
    const hours = new Map<string, HourWrite>();
    const notes = new Map<EnvironmentId, ReportNote>();
    const storageDays = new Map<string, StorageDay>();

    for (const report of reports) {
      const environmentId = report.environmentId;
      for (const totals of report.hours) {
        const key = keyOf(environmentId, millis(totals.hour));
        const held = hours.get(key);
        const newest =
          held === undefined || totals.version > held.version ? totals : held;
        const meters = { ...newest.meters };
        const verifiedVersions = { ...held?.verifiedVersions };
        for (const meter of verifiedMeters) {
          const version = held?.verifiedVersions[meter];
          const previous = held?.meters[meter];
          const value = totals.meters[meter];
          if (
            value !== undefined &&
            (version === undefined || totals.version > version)
          ) {
            verifiedVersions[meter] = totals.version;
            meters[meter] = value;
          } else if (previous !== undefined) {
            meters[meter] = previous;
          }
        }
        hours.set(
          key,
          new HourWrite({
            environmentId,
            hour: totals.hour,
            version: newest.version,
            meters,
            verifiedVersions,
          }),
        );
      }

      const reading =
        report.storageBytes === null
          ? null
          : new StorageReading({
              bytes: report.storageBytes,
              readAt: report.sentAt,
            });
      if (reading !== null) {
        const key = keyOf(environmentId, Day.millisOf(report.sentAt));
        const held = storageDays.get(key);
        if (held === undefined || reading.bytes > held.bytes) {
          storageDays.set(
            key,
            new StorageDay({
              environmentId,
              day: Day.startOf(report.sentAt),
              bytes: reading.bytes,
            }),
          );
        }
      }

      const held = notes.get(environmentId);
      const finalAt = report.final ? report.sentAt : null;
      notes.set(
        environmentId,
        held === undefined
          ? new ReportNote({
              environmentId,
              firstSentAt: report.sentAt,
              lastSentAt: report.sentAt,
              storage: reading,
              finalAt,
            })
          : new ReportNote({
              environmentId,
              firstSentAt: DateTime.min(held.firstSentAt, report.sentAt),
              lastSentAt: DateTime.max(held.lastSentAt, report.sentAt),
              storage:
                reading === null
                  ? held.storage
                  : held.storage === null ||
                      DateTime.isGreaterThanOrEqualTo(
                        reading.readAt,
                        held.storage.readAt,
                      )
                    ? reading
                    : held.storage,
              finalAt:
                finalAt === null
                  ? held.finalAt
                  : held.finalAt === null
                    ? finalAt
                    : DateTime.min(held.finalAt, finalAt),
            }),
      );
    }

    const written = sortedValues(hours);
    const days = new Map<string, DayKey>();
    const settled = new Map<string, Array<SettledHour>>();
    for (const row of written) {
      const day = Day.millisOf(row.hour);
      days.set(
        keyOf(row.environmentId, day),
        new DayKey({
          environmentId: row.environmentId,
          day: DateTime.makeUnsafe(day),
        }),
      );
      const list = settled.get(row.environmentId) ?? [];
      list.push(new SettledHour({ hour: row.hour, version: row.version }));
      settled.set(row.environmentId, list);
    }

    const environmentIds = [...notes.keys()].sort();
    return new LedgerBatch({
      environmentIds,
      hours: written,
      days: sortedValues(days),
      notes: environmentIds.flatMap((id) => {
        const note = notes.get(id);
        return note === undefined ? [] : [note];
      }),
      storageDays: sortedValues(storageDays),
      settlements: environmentIds.map(
        (environmentId) =>
          new Settlement({
            environmentId,
            hours: settled.get(environmentId) ?? [],
          }),
      ),
    });
  }
}
