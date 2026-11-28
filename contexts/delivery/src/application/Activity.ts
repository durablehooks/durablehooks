/**
 * The use case behind the overview: what an environment received and
 * delivered over the last hour, day or week, read from its counts.
 *
 * It reads a bounded number of small rows whatever the environment's
 * traffic, so it is safe to ask for often.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import * as Stats from "../domain/Stats.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { StatsRepository } from "./StatsRepository.ts";

/**
 * One bar of the chart: what settled in one step of the window, and how
 * many attempts failed and were scheduled to be tried again.
 */
export const ActivityStep = Schema.Struct({
  /** When the step starts. */
  at: Schema.DateTimeUtc,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});
export type ActivityStep = typeof ActivityStep.Type;

export const SourceActivity = Schema.Struct({
  /** The source's name, or `null` for requests whose path names none. */
  source: Schema.NullOr(Schema.String),
  received: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});
export type SourceActivity = typeof SourceActivity.Type;

export const DestinationActivity = Schema.Struct({
  destination: Schema.String,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});
export type DestinationActivity = typeof DestinationActivity.Type;

/** An environment's activity over one window. */
export class Activity extends Schema.Class<Activity>(
  "@durablehooks/delivery/Activity",
)({
  window: Stats.Window,
  from: Schema.DateTimeUtc,
  /** The end of the newest step, which is still filling. */
  until: Schema.DateTimeUtc,
  /** The width of one step of `steps`, in milliseconds. */
  stepMillis: Schema.Int,
  /** Requests received in the window. */
  received: Schema.Int,
  /** Requests received in the window of the same length before this one. */
  receivedBefore: Schema.Int,
  /** Deliveries settled in the window as delivered. */
  delivered: Schema.Int,
  /** Deliveries settled in the window as failed. */
  failed: Schema.Int,
  /**
   * Attempts in the window that failed and left their delivery pending, to
   * be tried again. A delivery retried three times counts three.
   */
  retried: Schema.Int,
  /** Deliveries pending now, whenever they were created. */
  pending: Schema.Int,
  /**
   * How long destinations took to answer in the window, in milliseconds:
   * the duration half of the attempts were within, and the one 95 in 100
   * were. `null` when no attempt was made. Read off duration buckets, so
   * each is accurate to the width of one.
   */
  responseMillis: Schema.NullOr(
    Schema.Struct({ median: Schema.Int, p95: Schema.Int }),
  ),
  /** Every step of the window, oldest first, empty ones included. */
  steps: Schema.Array(ActivityStep),
  /** Busiest first. */
  sources: Schema.Array(SourceActivity),
  /** Most failures first, then most attempts retried. */
  destinations: Schema.Array(DestinationActivity),
}) {}

export class ActivityOverview extends Context.Service<
  ActivityOverview,
  {
    /** The environment's activity over the window that ends now. */
    readonly over: (
      window: Stats.Window,
    ) => Effect.Effect<Activity, PersistenceError>;
  }
>()("@durablehooks/delivery/application/ActivityOverview") {
  static readonly layer = Layer.effect(
    ActivityOverview,
    Effect.gen(function* () {
      const stats = yield* StatsRepository;
      const deliveries = yield* DeliveryRepository;

      const over = Effect.fn("ActivityOverview.over")(function* (
        window: Stats.Window,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.activity.window": window,
        });
        const { from, until, stepMillis } = Stats.span(
          window,
          yield* DateTime.now,
        );
        const range = {
          from: DateTime.toEpochMillis(from),
          until: DateTime.toEpochMillis(until),
        };
        const length = range.until - range.from;

        const received = yield* stats.receivedBySource(range);
        const receivedBefore = yield* stats.receivedBySource({
          from: range.from - length,
          until: range.from,
        });
        const settled = yield* stats.settledByStep(range, stepMillis);
        const bySource = yield* stats.settledBySource(range);
        const byDestination = yield* stats.settledByDestination(range);
        const durations = yield* stats.durations(range);
        const pending = yield* deliveries.pendingCount;

        const settledAt = new Map(settled.map((step) => [step.at, step]));
        const steps: Array<ActivityStep> = [];
        for (let at = range.from; at < range.until; at += stepMillis) {
          const step = settledAt.get(at);
          steps.push({
            at: DateTime.makeUnsafe(at),
            delivered: step?.delivered ?? 0,
            failed: step?.failed ?? 0,
            retried: step?.retried ?? 0,
          });
        }

        const sources = new Map<string, SourceActivity>();
        const sourceNamed = (name: string): SourceActivity =>
          sources.get(name) ?? {
            source: name === "" ? null : name,
            received: 0,
            delivered: 0,
            failed: 0,
            retried: 0,
          };
        for (const row of received) {
          sources.set(row.source, {
            ...sourceNamed(row.source),
            received: row.received,
          });
        }
        for (const row of bySource) {
          sources.set(row.source, {
            ...sourceNamed(row.source),
            delivered: row.delivered,
            failed: row.failed,
            retried: row.retried,
          });
        }

        const sum = (counts: ReadonlyArray<number>): number =>
          counts.reduce((total, count) => total + count, 0);
        const median = Stats.percentile(durations, 0.5);
        const p95 = Stats.percentile(durations, 0.95);

        return new Activity({
          window,
          from,
          until,
          stepMillis,
          received: sum(received.map((row) => row.received)),
          receivedBefore: sum(receivedBefore.map((row) => row.received)),
          delivered: sum(steps.map((step) => step.delivered)),
          failed: sum(steps.map((step) => step.failed)),
          retried: sum(steps.map((step) => step.retried)),
          pending,
          responseMillis:
            median === null || p95 === null ? null : { median, p95 },
          steps,
          sources: [...sources.values()].sort(
            (a, b) => b.received - a.received,
          ),
          // A destination whose attempts are being retried is failing too,
          // a day before its deliveries run out of retries and count as
          // failed: it comes before the ones with nothing wrong.
          destinations: [...byDestination].sort(
            (a, b) => b.failed - a.failed || b.retried - a.retried,
          ),
        });
      });

      return ActivityOverview.of({ over });
    }),
  );
}
