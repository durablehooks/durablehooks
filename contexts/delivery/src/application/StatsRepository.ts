/**
 * The port through which the overview reads an environment's counts. The
 * counts are kept by the repositories that store requests and attempts, in
 * the same transaction as the change each one counts, so they never
 * disagree with it. This port only reads them back.
 *
 * Every range is `from` inclusive to `until` exclusive, in milliseconds
 * since the Unix epoch, on slot boundaries.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect } from "effect";

export interface Range {
  readonly from: number;
  readonly until: number;
}

export class StatsRepository extends Context.Service<
  StatsRepository,
  {
    /** Requests received in the range, by source. `""` is "no source". */
    readonly receivedBySource: (range: Range) => Effect.Effect<
      ReadonlyArray<{
        readonly source: string;
        readonly received: number;
      }>,
      PersistenceError
    >;

    /**
     * Deliveries settled in the range, and attempts that left theirs to be
     * retried, in steps of `stepMillis` counted from `range.from`. A step
     * in which no attempt was recorded is not in the answer.
     */
    readonly settledByStep: (
      range: Range,
      stepMillis: number,
    ) => Effect.Effect<
      ReadonlyArray<{
        readonly at: number;
        readonly delivered: number;
        readonly failed: number;
        readonly retried: number;
      }>,
      PersistenceError
    >;

    /**
     * Deliveries settled, and attempts retried, in the range, by source.
     * `""` is "no source".
     */
    readonly settledBySource: (range: Range) => Effect.Effect<
      ReadonlyArray<{
        readonly source: string;
        readonly delivered: number;
        readonly failed: number;
        readonly retried: number;
      }>,
      PersistenceError
    >;

    /** Deliveries settled, and attempts retried, in the range, by destination. */
    readonly settledByDestination: (range: Range) => Effect.Effect<
      ReadonlyArray<{
        readonly destination: string;
        readonly delivered: number;
        readonly failed: number;
        readonly retried: number;
      }>,
      PersistenceError
    >;

    /**
     * How many attempts recorded in the range, whether or not they settled
     * their delivery, fell in each duration bucket of
     * `Stats.durationEdges`, first bucket first.
     */
    readonly durations: (
      range: Range,
    ) => Effect.Effect<ReadonlyArray<number>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/StatsRepository") {}
