/**
 * The port to an environment's own meter: the hours it has counted and
 * where each stands with the ledger, and where its reporting stands as a
 * whole.
 *
 * Counting is not here. A count is written by whatever stores the thing
 * counted, in the same transaction (in this codebase, the delivery
 * context's repositories, beside the chart's counts), so the two cannot
 * disagree. This port reads what was counted and keeps track of reporting
 * it.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { FlushState } from "../domain/FlushState.ts";
import type { MeterHour } from "../domain/MeterHour.ts";
import type { SettledHour } from "../domain/SettledHour.ts";

export class MeterRepository extends Context.Service<
  MeterRepository,
  {
    /**
     * Unsettled hours, oldest first, no more than `limit`; with `after`,
     * only hours after that one. Read without walking the hours the ledger
     * already holds, however many an environment has.
     */
    readonly unsettled: (query: {
      readonly limit: number;
      readonly after: DateTime.Utc | undefined;
    }) => Effect.Effect<ReadonlyArray<MeterHour>, PersistenceError>;

    /** Hours counted since they were last sent, oldest first, no more than `limit`. */
    readonly unsent: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MeterHour>, PersistenceError>;

    /**
     * Notes that a report holding these hours, at these versions, was sent
     * at `at`: each hour's sent version becomes the larger of the two, the
     * time is kept, and one more report is unconfirmed. All of it or none.
     */
    readonly recordSent: (
      hours: ReadonlyArray<SettledHour>,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Notes that the ledger holds these hours at these versions: each
     * hour's settled version becomes the larger of the two, so a count
     * added since leaves it unsettled. If nothing is left unsettled, no
     * report is unconfirmed any more. All of it or none. An hour this
     * environment does not have is passed over.
     */
    readonly settle: (
      hours: ReadonlyArray<SettledHour>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * The newest hours, settled or not, newest first, no more than
     * `limit`: what the meter holds now, for a reader that is not
     * reporting (a test, or an operator's look at one environment).
     */
    readonly recent: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MeterHour>, PersistenceError>;

    /** Where reporting stands: `FlushState.initial` until a report is sent. */
    readonly flushState: Effect.Effect<FlushState, PersistenceError>;
  }
>()("@durablehooks/usage/application/MeterRepository") {}
