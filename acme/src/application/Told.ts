/**
 * What Acme has told Slack, and is about to, kept in its ledger so that a
 * restart, a new isolate or two ticks at once never lose it or tell it
 * twice: which wrong events have been told, how each part of the service
 * stands (`domain/Reach.ts`) and each scenario (`domain/Troubles.ts`),
 * and what a tick decided to tell and has not yet (a `Telling`). The port
 * the use case writes and reads through; `adapters/ToldD1.ts` keeps it in
 * D1.
 *
 * D1 has no transaction, so what must not be half done is one row: a
 * tick's decision (`record`) is written whole before anything it decides
 * is changed or posted, and its changes are each made over again,
 * harmlessly, until it is marked `applied`. And one tick at a time tells:
 * the one whose write took the lease (`takeLease`), a single conditional
 * statement. What a tick or a run heard of the service is kept whether
 * or not it takes the lease (`observe`, a row per part, only ever added),
 * and the tick that holds it folds every row waiting into the parts'
 * states: a tick that could not tell, and a run, which never tells, still
 * count.
 */
import { Context, type DateTime, type Effect } from "effect";
import type { Observed, Part, ReachState } from "../domain/Reach.ts";
import type { Trouble, WrongEvent } from "../domain/Troubles.ts";
import type { LedgerError } from "./Ledger.ts";

/** What a tick's decision changes, each change made whole. */
export interface Changes {
  /** Wrong events told: counted in `troubles`, said or not. */
  readonly told: ReadonlyArray<string>;
  readonly reach: ReadonlyArray<{
    readonly part: Part;
    readonly state: ReachState;
  }>;
  readonly troubles: ReadonlyArray<{
    readonly scenario: string;
    readonly state: Trouble;
  }>;
  /** The observations folded into `reach`, forgotten with it. */
  readonly folded: ReadonlyArray<number>;
}

/** A tick's observation of a part, as kept until it is folded. */
export interface KeptObservation extends Observed {
  readonly seq: number;
}

/** What a tick decided to tell, as kept until it is all done. */
export interface Telling {
  readonly seq: number;
  /** The tick that decided it. */
  readonly at: DateTime.Utc;
  /** The posts' texts, posted in this order. */
  readonly posts: ReadonlyArray<string>;
  /** How many of them are settled: posted, or refused for good. */
  readonly settled: number;
  readonly changes: Changes;
  /** Whether its changes have been made. */
  readonly applied: boolean;
}

export class Told extends Context.Service<
  Told,
  {
    /**
     * Takes the lease to tell, for `holder`, until `until`, if nobody
     * holds it at `now`. True when this call took it.
     */
    readonly takeLease: (
      holder: string,
      now: DateTime.Utc,
      until: DateTime.Utc,
    ) => Effect.Effect<boolean, LedgerError>;
    /** Gives the lease back, if `holder` still holds it. */
    readonly releaseLease: (holder: string) => Effect.Effect<void, LedgerError>;

    /** The tellings not yet done, in the order they were decided. */
    readonly tellings: Effect.Effect<ReadonlyArray<Telling>, LedgerError>;
    /** Keeps a tick's decision, before any of it is done. */
    readonly record: (
      at: DateTime.Utc,
      posts: ReadonlyArray<string>,
      changes: Changes,
    ) => Effect.Effect<Telling, LedgerError>;
    /** Marks a telling's changes made. */
    readonly applied: (seq: number) => Effect.Effect<void, LedgerError>;
    /** Marks the first `count` of a telling's posts settled. */
    readonly settled: (
      seq: number,
      count: number,
    ) => Effect.Effect<void, LedgerError>;
    /**
     * Forgets every telling that is all done (its changes made, each of
     * its posts settled), however many, in one statement. One that is all
     * done has nothing to post, so forgetting it, wherever it is in the
     * order, moves no post ahead of another.
     */
    readonly forgetDone: Effect.Effect<void, LedgerError>;

    /** Up to `limit` events that came out wrong and are not told, oldest first. */
    readonly untold: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<WrongEvent>, LedgerError>;
    /**
     * Whether any event of `scenario` came out wrong and is not told,
     * however many untold events of others come before it.
     */
    readonly hasUntold: (
      scenario: string,
    ) => Effect.Effect<boolean, LedgerError>;
    /** Marks these events told `at`, unless they already are. */
    readonly markTold: (
      ids: ReadonlyArray<string>,
      at: DateTime.Utc,
    ) => Effect.Effect<void, LedgerError>;

    /**
     * Keeps a tick's or a run's observations of the service, a row each,
     * whether or not it holds the lease.
     */
    readonly observe: (
      observed: ReadonlyArray<Observed>,
    ) => Effect.Effect<void, LedgerError>;
    /** Up to `limit` observations not yet folded, in the order kept. */
    readonly observations: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<KeptObservation>, LedgerError>;
    /** Forgets these observations, folded; any already gone stay gone. */
    readonly forgetObservations: (
      seqs: ReadonlyArray<number>,
    ) => Effect.Effect<void, LedgerError>;

    readonly reach: Effect.Effect<ReadonlyMap<Part, ReachState>, LedgerError>;
    readonly writeReach: (
      part: Part,
      state: ReachState,
    ) => Effect.Effect<void, LedgerError>;
    readonly troubles: Effect.Effect<ReadonlyMap<string, Trouble>, LedgerError>;
    readonly writeTrouble: (
      scenario: string,
      trouble: Trouble,
    ) => Effect.Effect<void, LedgerError>;
    /** Whether an event of `scenario` sent at or after `from` came out right. */
    readonly rightSince: (
      scenario: string,
      from: DateTime.Utc,
    ) => Effect.Effect<boolean, LedgerError>;
  }
>()("acme/application/Told") {}
