/**
 * What Acme has told Slack, kept in its ledger so that a restart, a new
 * isolate or two ticks at once never tell it again: which wrong events
 * have been told, how each part of the service stands (`domain/Reach.ts`)
 * and each scenario (`domain/Troubles.ts`). The port the use case writes
 * and reads through; `adapters/ToldD1.ts` keeps it in D1.
 *
 * With no transaction, a write that decides something is conditional, as
 * the ledger's are: a wrong event is told by the tick whose write claimed
 * it, and a state is written only over the revision it was read at, so of
 * two ticks that read the same state, one changes it and says so.
 */
import { Context, type DateTime, type Effect } from "effect";
import type { Part, ReachState } from "../domain/Reach.ts";
import type { Trouble, WrongEvent } from "../domain/Troubles.ts";
import type { LedgerError } from "./Ledger.ts";

/** A state as it was read, with the revision a write must find. */
export interface Read<A> {
  readonly state: A;
  /** `null` when nothing is kept yet. */
  readonly revision: number | null;
}

export class Told extends Context.Service<
  Told,
  {
    /**
     * Claims up to `limit` events that came out wrong and have not been
     * told, oldest first, marking them told `at`. Gives the ones this call
     * claimed: none another call has.
     */
    readonly claimWrong: (
      at: DateTime.Utc,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<WrongEvent>, LedgerError>;
    /** Gives back a claim made `at` that could not be told, for a later tick. */
    readonly releaseWrong: (
      ids: ReadonlyArray<string>,
      at: DateTime.Utc,
    ) => Effect.Effect<void, LedgerError>;
    readonly reach: Effect.Effect<
      ReadonlyMap<Part, Read<ReachState>>,
      LedgerError
    >;
    /** Writes a part's state over `revision`; says whether it was written. */
    readonly writeReach: (
      part: Part,
      state: ReachState,
      revision: number | null,
    ) => Effect.Effect<Read<ReachState> | null, LedgerError>;
    readonly troubles: Effect.Effect<
      ReadonlyMap<string, Read<Trouble>>,
      LedgerError
    >;
    /** Writes a scenario's state over `revision`; says whether it was written. */
    readonly writeTrouble: (
      scenario: string,
      trouble: Trouble,
      revision: number | null,
    ) => Effect.Effect<Read<Trouble> | null, LedgerError>;
    /** Whether an event of `scenario` sent at or after `from` came out right. */
    readonly rightSince: (
      scenario: string,
      from: DateTime.Utc,
    ) => Effect.Effect<boolean, LedgerError>;
  }
>()("acme/application/Told") {}
