/**
 * The ledger: every event Acme sent, what it was promised, what arrived
 * for it, what the service's API said, and the verdict. The port the use
 * cases write and read through; `adapters/LedgerD1.ts` keeps it in D1.
 *
 * Its methods are shaped for D1's limits: a statement binds at most 100
 * values and nothing holds a transaction, so many rows are written in one
 * statement each, and every read is by an index. The report reads only the
 * window it covers, the checker only the open events due a check.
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
  readonly ingestStatus: number;
  readonly ingestError: string | null;
  readonly requestId: string | null;
  readonly deliveryIds: ReadonlyArray<string> | null;
}

/** An event as it is kept. */
export interface StoredEvent {
  readonly id: CanaryEventId;
  readonly scenario: string;
  readonly sentAt: DateTime.Utc;
  readonly deadline: DateTime.Utc;
  readonly plan: Plan;
  readonly ingestStatus: number | null;
  readonly ingestError: string | null;
  readonly requestId: string | null;
  readonly deliveryIds: ReadonlyArray<string> | null;
  readonly replayedAt: DateTime.Utc | null;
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
  readonly verdict: CanaryVerdict;
  readonly finding: string | null;
  readonly steps: ReadonlyArray<CanaryStep>;
  readonly checkedAt: DateTime.Utc;
  readonly nextCheckAt: DateTime.Utc;
  readonly said: Said | null;
  readonly replayedAt: DateTime.Utc | null;
  readonly replayError: string | null;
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
    /** Which of these events have been sent already. */
    readonly existing: (
      ids: ReadonlyArray<CanaryEventId>,
    ) => Effect.Effect<ReadonlySet<string>, LedgerError>;
    /** Keeps events about to be sent, before they are: a receiver must know one when its first attempt arrives. */
    readonly insert: (
      events: ReadonlyArray<NewEvent>,
    ) => Effect.Effect<void, LedgerError>;
    readonly recordSends: (
      sends: ReadonlyArray<Sending>,
    ) => Effect.Effect<void, LedgerError>;
    readonly find: (
      id: CanaryEventId,
    ) => Effect.Effect<Option.Option<StoredEvent>, LedgerError>;
    /**
     * Keeps an arrival, or counts a repeat of one already kept, and makes
     * its event due a check now if it is open.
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
     * their arrivals. Says how many events went.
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
