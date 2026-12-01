/**
 * The port through which the overview reads an environment's counts. The
 * counts are kept by the repositories that store requests and attempts, in
 * the same transaction as the change each one counts, so they never
 * disagree with it. This port only reads them back.
 *
 * Every range is `from` inclusive to `until` exclusive, on slot boundaries.
 * How the counts are keyed in storage (a source, or none) is the adapter's
 * business: this port speaks of a source as the rest of the context does.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Duration, type Effect } from "effect";

export interface Range {
  readonly from: DateTime.Utc;
  readonly until: DateTime.Utc;
}

export class StatsRepository extends Context.Service<
  StatsRepository,
  {
    /**
     * Requests received in the range, by source, and of those how many
     * were verified, failed verification, and were held (a part of the
     * failed). `null` for requests whose path named none.
     */
    readonly receivedBySource: (range: Range) => Effect.Effect<
      ReadonlyArray<{
        readonly source: string | null;
        readonly received: number;
        readonly verified: number;
        readonly failed: number;
        readonly held: number;
      }>,
      PersistenceError
    >;

    /**
     * Requests held in the range, in steps of `step` counted from
     * `range.from`. A step in which nothing was received is not in the
     * answer.
     */
    readonly heldByStep: (
      range: Range,
      step: Duration.Duration,
    ) => Effect.Effect<
      ReadonlyArray<{
        /** When the step starts. */
        readonly at: DateTime.Utc;
        readonly held: number;
      }>,
      PersistenceError
    >;

    /**
     * Deliveries settled in the range, and attempts that left theirs to be
     * retried, in steps of `step` counted from `range.from`. A step in
     * which no attempt was recorded is not in the answer.
     */
    readonly settledByStep: (
      range: Range,
      step: Duration.Duration,
    ) => Effect.Effect<
      ReadonlyArray<{
        /** When the step starts. */
        readonly at: DateTime.Utc;
        readonly delivered: number;
        readonly failed: number;
        readonly retried: number;
      }>,
      PersistenceError
    >;

    /**
     * Deliveries settled, and attempts retried, in the range, by source.
     * `null` for deliveries with none.
     */
    readonly settledBySource: (range: Range) => Effect.Effect<
      ReadonlyArray<{
        readonly source: string | null;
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
