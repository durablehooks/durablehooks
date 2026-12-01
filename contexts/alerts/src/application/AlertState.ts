/**
 * The port that keeps what the rate rule needs (`RateRule.ts`), in the
 * environment's own database: when each destination's last "opened" alert
 * was sent, and each live issue this context has heard open: told, or held
 * until its destination's window is over.
 *
 * `claimOpening` is one statement, so two issues of one destination opening
 * at once cannot both be told: the first to write the time wins.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { AlertIssue } from "../domain/Alert.ts";

/** Whether an issue's opening was told, or is held. */
export type Standing = "told" | "held";

/** An issue held, with what it was when it opened. */
export interface Held {
  readonly issue: AlertIssue;
  /** When its destination's window is over. */
  readonly until: DateTime.Utc;
}

export class AlertState extends Context.Service<
  AlertState,
  {
    /**
     * Records `at` as the destination's last "opened" alert, unless one
     * was after `since`: then answers that one, and writes nothing.
     * `None` is "claimed".
     */
    readonly claimOpening: (
      destination: string,
      at: DateTime.Utc,
      since: DateTime.Utc,
    ) => Effect.Effect<Option.Option<DateTime.Utc>, PersistenceError>;
    /** Records issues as told. */
    readonly told: (
      issues: ReadonlyArray<AlertIssue>,
    ) => Effect.Effect<void, PersistenceError>;
    /** Records an issue as held until its destination's window is over. */
    readonly hold: (
      issue: AlertIssue,
      until: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;
    /**
     * Whether an issue was told or held, if it was heard at all, and the
     * issue as it was heard.
     */
    readonly standing: (issueId: string) => Effect.Effect<
      Option.Option<{
        readonly standing: Standing;
        readonly issue: AlertIssue;
      }>,
      PersistenceError
    >;
    /** Forgets issues: resolved, or held and no longer live. */
    readonly forget: (
      issueIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, PersistenceError>;
    /** Every issue held, oldest first. */
    readonly held: Effect.Effect<ReadonlyArray<Held>, PersistenceError>;
  }
>()("@durablehooks/alerts/application/AlertState") {}
