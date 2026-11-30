/**
 * The ledger: every event Acme sent, what it was promised, what arrived
 * for it, what the service's API said, and the verdict. The port the use
 * cases write and read through; `adapters/LedgerD1.ts` keeps it in D1.
 *
 * Its methods are shaped for D1's limits: a statement binds at most 100
 * values and nothing holds a transaction, so many rows are written in one
 * statement each, and every read is by an index. The report reads only the
 * window it covers, the checker only the open events due a check.
 *
 * With no transaction, two ticks (the cron and `POST /tick`) can run at
 * once, and an attempt can arrive while a check runs. So the writes that
 * decide something are conditional: an event is sent only by the tick
 * whose write made it (`insert`, `reclaim`), a replay is asked for only by
 * the check whose write claimed it (`claimReplay`), and a check is saved
 * only over the event as the check read it (`revision`).
 */
import type {
  CanaryEventId,
  CanaryEventSummary,
  CanaryStep,
  CanaryVerdict,
} from "@durablehooks/api/Canary";
import {
  Context,
  type DateTime,
  type Effect,
  type Option,
  Schema,
} from "effect";
import type { Arrival } from "../domain/Arrival.ts";
import type { Plan } from "../domain/Plan.ts";
import type { Said } from "../domain/Said.ts";
import type { IngestAnswer } from "./Service.ts";

/** The ledger could not be read or written right now. */
export class LedgerError extends Schema.TaggedError<LedgerError>()(
  "LedgerError",
  { operation: Schema.String, message: Schema.String },
) {}

/** An event as it is about to be sent. */
export interface NewEvent {
  readonly id: CanaryEventId;
  readonly scenario: string;
  readonly sentAt: DateTime.Utc;
  readonly deadline: DateTime.Utc;
  readonly plan: Plan;
}

/** How ingest answered an event. */
export interface Sending {
  readonly id: CanaryEventId;
  /** When the tick that sent it did: its answer is kept only over that tick's send. */
  readonly sentAt: DateTime.Utc;
  readonly ingestStatus: number;
  readonly ingestError: string | null;
  readonly ingestAnswer: IngestAnswer | null;
  readonly requestId: string | null;
  readonly deliveryIds: ReadonlyArray<string> | null;
}

/**
 * An event already kept, as the sender sees it: whether ingest's answer to
 * it was recorded, and whether anything arrived for it.
 */
export interface Reservation {
  /** When the tick that kept it did. */
  readonly sentAt: DateTime.Utc;
  readonly answered: boolean;
  readonly arrived: boolean;
}

/** An event as it is kept. */
export interface StoredEvent {
  readonly id: CanaryEventId;
  /** Counted up by every write a check reads; a check is saved only over the one it read. */
  readonly revision: number;
  readonly scenario: string;
  readonly sentAt: DateTime.Utc;
  readonly deadline: DateTime.Utc;
  readonly plan: Plan;
  readonly ingestStatus: number | null;
  readonly ingestError: string | null;
  readonly ingestAnswer: IngestAnswer | null;
  readonly requestId: string | null;
  readonly deliveryIds: ReadonlyArray<string> | null;
  readonly replayedAt: DateTime.Utc | null;
  /** When a check claimed the replay; with no outcome kept, it may or may not have been made. */
  readonly replayClaimedAt: DateTime.Utc | null;
  readonly replayError: string | null;
  readonly said: Said | null;
  readonly verdict: CanaryVerdict;
  readonly finding: string | null;
  readonly steps: ReadonlyArray<CanaryStep> | null;
  readonly checkedAt: DateTime.Utc | null;
}

/** What a check of an event came to. */
export interface Checked {
  readonly id: CanaryEventId;
  /** Which event of that id: the moment of the send it read. */
  readonly sentAt: DateTime.Utc;
  /** The event's revision when the check read it, or when it claimed the replay. */
  readonly revision: number;
  readonly verdict: CanaryVerdict;
  readonly finding: string | null;
  readonly steps: ReadonlyArray<CanaryStep>;
  readonly checkedAt: DateTime.Utc;
  readonly nextCheckAt: DateTime.Utc;
  readonly said: Said | null;
  readonly replayedAt: DateTime.Utc | null;
  readonly replayError: string | null;
  /**
   * The claim this check made, given back: the service refused the replay
   * for now (a 5xx), so none was made and a later check may ask again.
   */
  readonly releasedClaim: DateTime.Utc | null;
  readonly firstAttemptMillis: number | null;
  readonly repeats: number;
}

/** Events of one scenario sent in one hour, by where their checks stand. */
export interface HourCount {
  readonly scenario: string;
  /** The hour's start. */
  readonly hour: DateTime.Utc;
  readonly verdict: CanaryVerdict;
  readonly count: number;
  readonly repeats: number;
}

export interface Window {
  readonly counts: ReadonlyArray<HourCount>;
  /** Over the events whose first attempt arrived; `null` if none did. */
  readonly firstAttemptMillis: {
    readonly median: number;
    readonly p99: number;
  } | null;
}

export interface EventsQuery {
  readonly limit: number;
  readonly before: CanaryEventId | undefined;
  readonly scenario: string | undefined;
  readonly verdict: CanaryVerdict | undefined;
}

export interface Heartbeat {
  readonly lastSentAt: DateTime.Utc | null;
  readonly lastCheckedAt: DateTime.Utc | null;
}

export class Ledger extends Context.Service<
  Ledger,
  {
    /** Which of these events are kept already, and how each stands. */
    readonly existing: (
      ids: ReadonlyArray<CanaryEventId>,
    ) => Effect.Effect<ReadonlyMap<string, Reservation>, LedgerError>;
    /**
     * Keeps events about to be sent, before they are: a receiver must know
     * one when its first attempt arrives. Says which this call kept: one
     * already kept, by another tick, is not, and is not this tick's to send.
     */
    readonly insert: (
      events: ReadonlyArray<NewEvent>,
    ) => Effect.Effect<ReadonlySet<string>, LedgerError>;
    /**
     * Makes events kept by a tick that never recorded sending them this
     * tick's: their moment, deadline and plan replaced. Only where each is
     * still as `reservedAt` says, with no answer recorded and nothing
     * arrived; says which it took.
     */
    readonly reclaim: (
      events: ReadonlyArray<{
        readonly event: NewEvent;
        readonly reservedAt: DateTime.Utc;
      }>,
    ) => Effect.Effect<ReadonlySet<string>, LedgerError>;
    /** Ingest's answers, each kept only over the send it answers. */
    readonly recordSends: (
      sends: ReadonlyArray<Sending>,
    ) => Effect.Effect<void, LedgerError>;
    /**
     * Deletes events that were kept and never sent: each only while it is
     * still as `sentAt` says, with no answer recorded and nothing arrived.
     */
    readonly forget: (
      events: ReadonlyArray<{
        readonly id: CanaryEventId;
        readonly sentAt: DateTime.Utc;
      }>,
    ) => Effect.Effect<void, LedgerError>;
    readonly find: (
      id: CanaryEventId,
    ) => Effect.Effect<Option.Option<StoredEvent>, LedgerError>;
    /**
     * Keeps an arrival, or counts a repeat of one already kept, while its
     * event is kept; counts the event's revision up and makes it due a
     * check now. An event that came out right is opened again by it, so
     * the attempt is judged; one that came out wrong stays wrong.
     */
    readonly arrive: (
      id: CanaryEventId,
      arrival: Arrival,
    ) => Effect.Effect<void, LedgerError>;
    readonly arrivals: (
      ids: ReadonlyArray<CanaryEventId>,
    ) => Effect.Effect<
      ReadonlyMap<string, ReadonlyArray<Arrival>>,
      LedgerError
    >;
    /** Open events due a check by `now`, the most overdue first. */
    readonly due: (
      now: DateTime.Utc,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, LedgerError>;
    /**
     * Claims an event's replay, before it is asked for: only while the
     * event is open, as the check read it (`sentAt`, `revision`), and its
     * replay unclaimed and unanswered. Gives the event's revision after the
     * claim, which the check saves over; none if another check has it.
     */
    readonly claimReplay: (input: {
      readonly id: CanaryEventId;
      readonly sentAt: DateTime.Utc;
      readonly revision: number;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<Option.Option<number>, LedgerError>;
    /**
     * Saves each check over the event as it read it: only where the event
     * of that `sentAt` is still open and at the revision the check read.
     * Anywhere else the verdict is not saved, and the event stays as it
     * is, due again if something arrived. What the check learnt of the
     * service (its API's account, a replay made or refused, a claim given
     * back) is kept either way, and a change to the replay counts the
     * revision up, so no check that read the replay as it was is saved
     * over it.
     */
    readonly save: (
      checks: ReadonlyArray<Checked>,
    ) => Effect.Effect<void, LedgerError>;
    /** Counts by scenario, hour and verdict of the events sent in `[from, until)`. */
    readonly window: (
      from: DateTime.Utc,
      until: DateTime.Utc,
    ) => Effect.Effect<Window, LedgerError>;
    /** A page of events, newest first, and whether there is more. */
    readonly list: (query: EventsQuery) => Effect.Effect<
      {
        readonly events: ReadonlyArray<CanaryEventSummary>;
        readonly more: boolean;
      },
      LedgerError
    >;
    /**
     * Deletes up to `limit` events due before `rightBefore` that came out
     * right, and as many due before `wrongBefore` that came out wrong, with
     * their arrivals, in one statement: one opened again meanwhile is not
     * deleted. Says how many events went.
     */
    readonly prune: (input: {
      readonly rightBefore: string;
      readonly wrongBefore: string;
      readonly limit: number;
    }) => Effect.Effect<number, LedgerError>;
    readonly beat: (
      which: "sent" | "checked",
      at: DateTime.Utc,
    ) => Effect.Effect<void, LedgerError>;
    readonly heartbeat: Effect.Effect<Heartbeat, LedgerError>;
  }
>()("acme/application/Ledger") {}
