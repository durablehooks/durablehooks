/**
 * The port to what has been said of each error's signature
 * (`ErrorEntry`): rows of `notice_cooldowns` in the control database,
 * apart from the checks' rows by their key (`error:<signature>`), which
 * the notifier alone reads and writes (`adapters/d1`). The rules are in
 * `ErrorGroups.ts`; this only keeps them.
 *
 * Each method is one statement: the control database holds no
 * transaction. Two notifiers may take batches off the queue at once, so
 * deciding that a signature is new is one statement too (`claim`), which
 * only one of them wins.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { ErrorEntry } from "../domain/ErrorGroups.ts";
import type { ErrorSample } from "../domain/ErrorTrace.ts";

/** A signature's row, and a count to add to it or take from it. */
export interface Counted {
  readonly key: string;
  readonly count: number;
}

export class ErrorCooldowns extends Context.Service<
  ErrorCooldowns,
  {
    /**
     * Claims a signature as new, at `at`: makes its row, with `count`
     * pending and the error to say, or makes a row anew that has heard
     * nothing since `staleBefore`. True when this call made it, and so
     * says it; false when the row was live.
     */
    readonly claim: (input: {
      readonly key: string;
      readonly sample: ErrorSample;
      readonly count: number;
      readonly at: DateTime.Utc;
      readonly staleBefore: DateTime.Utc;
    }) => Effect.Effect<boolean, PersistenceError>;

    /** Adds to a live row's count, and says it was seen at `at`. */
    readonly count: (
      input: Counted & { readonly at: DateTime.Utc },
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Records that these counts were said at `at`: each row's count is
     * lessened by as many as were said (so what was counted meanwhile
     * stays), and when it was last said moves.
     */
    readonly said: (input: {
      readonly counts: ReadonlyArray<Counted>;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<void, PersistenceError>;

    /**
     * Gives up a claim made at `at` with `count` pending whose error could
     * not be said, so the next time it is new again. A row claimed at
     * another time is kept, and so is one counted since the claim: what
     * another notifier counted is said by the hourly roll-up, not lost.
     */
    readonly release: (input: {
      readonly key: string;
      readonly at: DateTime.Utc;
      readonly count: number;
    }) => Effect.Effect<void, PersistenceError>;

    /** Every error's row. */
    readonly list: Effect.Effect<ReadonlyArray<ErrorEntry>, PersistenceError>;

    /**
     * Forgets these rows, but only those with nothing counted that have
     * heard nothing since `before`: one that happened again meanwhile
     * stays.
     */
    readonly forget: (input: {
      readonly keys: ReadonlyArray<string>;
      readonly before: DateTime.Utc;
    }) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/notices/application/ErrorCooldowns") {}
