/**
 * The port to where the operator log is kept. Each method is one statement,
 * since the control database cannot hold a transaction: an action is added
 * as `started`, and its end is a second, separate write.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type {
  ActionName,
  OperatorAction,
  OperatorActionId,
  Outcome,
  TargetKind,
} from "../domain/OperatorAction.ts";
import type { UserId } from "../domain/UserId.ts";

/**
 * What narrows the log, each part optional and all of them together: one
 * operator (an address in lower case, compared without regard to case),
 * one action, one outcome, and one target, by kind and identifier.
 */
export interface LogFilter {
  readonly operator?: string | undefined;
  readonly action?: ActionName | undefined;
  readonly outcome?: Outcome | undefined;
  readonly target?:
    { readonly kind: TargetKind; readonly id: string } | undefined;
}

export class OperatorLogRepository extends Context.Service<
  OperatorLogRepository,
  {
    readonly add: (
      action: OperatorAction,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Records how an action ended. The operator's account is filled in when
     * it was not known at the start, as for a sign-in; it is never changed
     * once known.
     */
    readonly end: (input: {
      readonly id: OperatorActionId;
      readonly outcome: Exclude<Outcome, "started">;
      readonly endedAt: DateTime.Utc;
      readonly operatorUserId: UserId | null;
    }) => Effect.Effect<void, PersistenceError>;

    /**
     * Actions newest first, up to `limit`, older than `before` if given,
     * and only those `filter` lets through.
     */
    readonly list: (
      query: {
        readonly limit: number;
        readonly before: OperatorActionId | undefined;
      } & LogFilter,
    ) => Effect.Effect<ReadonlyArray<OperatorAction>, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/OperatorLogRepository") {}
