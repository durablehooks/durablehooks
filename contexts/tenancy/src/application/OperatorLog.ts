/**
 * The operator log: every action an operator takes in the control plane,
 * and every sign-in to it, newest first.
 *
 * The rule it keeps is that an action is recorded before it is done. `record`
 * writes the action as `started`, and only once that write has succeeded
 * runs it; how it ended is a second write. If the first write fails, the
 * action is not done. If the second fails, the action stands, its row says
 * `started`, and the failure is logged: nothing an operator does goes
 * unrecorded. A use case of the control plane is written as
 * `log.record({ operator, action, target, reason }, effect)`, and there is
 * no other way to run one.
 *
 * Once an action has ended, and its end was written (or writing it failed),
 * the log's listener is told (`OperatorLogListener`): the admin Worker
 * tells whoever runs the service. Nothing the listener does changes the
 * action's result.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { normalizeAddress, type Operator } from "../domain/Operator.ts";
import * as OperatorAction from "../domain/OperatorAction.ts";
import type { UserId } from "../domain/UserId.ts";
import { OperatorLogListener } from "./OperatorLogListener.ts";
import {
  type LogFilter,
  OperatorLogRepository,
} from "./OperatorLogRepository.ts";

/** The largest page `list` returns, whatever the caller asks for. */
export const maxPageSize = 100;

export const OperatorLogPage = Schema.Struct({
  items: Schema.Array(OperatorAction.OperatorAction),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(OperatorAction.OperatorActionId),
});
export type OperatorLogPage = typeof OperatorLogPage.Type;

/** What an operator is about to do, as the log records it. */
export interface Entry {
  readonly operator: Operator;
  readonly action: OperatorAction.ActionName;
  readonly target?: OperatorAction.Target | undefined;
  readonly reason?: OperatorAction.Reason | undefined;
}

/** How an effect's ending is recorded. */
const outcomeOf = (
  exit: Exit.Exit<unknown, unknown>,
): Exclude<OperatorAction.Outcome, "started"> =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Cause.hasInterruptsOnly(exit.cause)
      ? "interrupted"
      : "failed";

export class OperatorLog extends Context.Service<
  OperatorLog,
  {
    /**
     * Records the action, then does it, then records how it ended. Fails
     * without doing it if the action could not be recorded.
     */
    readonly record: <A, E, R>(
      entry: Entry,
      act: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | PersistenceError, R>;

    /**
     * Records an attempt to sign in to the control plane with an operator's
     * address, then makes it. `accountOf` says which account the attempt
     * signed in to, or `None` when the sign-in system refused it, and the
     * row is ended with that. Only an address on the list should be
     * recorded, so a tenant cannot fill the log. `way` says how they
     * signed in (a password unless told), each its own action.
     */
    readonly signIn: <A, E, R>(
      email: string,
      attempt: Effect.Effect<A, E, R>,
      accountOf: (result: A) => Option.Option<UserId>,
      way?: OperatorAction.SignInWay,
    ) => Effect.Effect<A, E | PersistenceError, R>;

    /**
     * A page of the log, newest first, narrowed by `filter` if given: one
     * operator's address (without regard to case), one action, one
     * outcome, one target. `before` pages through whatever it narrows to.
     */
    readonly list: (
      query: {
        readonly limit: number;
        readonly before?: OperatorAction.OperatorActionId | undefined;
      } & LogFilter,
    ) => Effect.Effect<OperatorLogPage, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/OperatorLog") {
  static readonly layer = Layer.effect(
    OperatorLog,
    Effect.gen(function* () {
      const repository = yield* OperatorLogRepository;
      const random = yield* SecureRandom.SecureRandom;
      const listener = yield* OperatorLogListener;

      /** Writes the action as started. */
      const begin = (input: {
        readonly operatorUserId: UserId | null;
        readonly operatorEmail: string;
        readonly action: OperatorAction.ActionName;
        readonly target?: OperatorAction.Target | undefined;
        readonly reason?: OperatorAction.Reason | undefined;
      }) =>
        Effect.gen(function* () {
          const action = OperatorAction.OperatorAction.started({
            ...input,
            id: yield* OperatorAction.generate.pipe(
              Effect.provideService(SecureRandom.SecureRandom, random),
            ),
            at: yield* DateTime.now,
          });
          yield* repository.add(action);
          return action;
        });

      /**
       * Writes how an action ended, then tells the listener. A failure to
       * write is logged and goes no further: the action has already
       * happened, and its row says so. The listener is told either way,
       * and whatever becomes of it is logged and dropped.
       */
      const finish = (
        action: OperatorAction.OperatorAction,
        outcome: Exclude<OperatorAction.Outcome, "started">,
        operatorUserId: UserId | null,
      ) =>
        Effect.gen(function* () {
          const endedAt = yield* DateTime.now;
          const recorded = yield* repository
            .end({ id: action.id, outcome, endedAt, operatorUserId })
            .pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.logWarning(
                  "could not record how an operator's action ended",
                  error,
                ).pipe(Effect.as(false)),
              ),
            );
          yield* Effect.suspend(() =>
            listener.ended({
              action: new OperatorAction.OperatorAction({
                id: action.id,
                at: action.at,
                operatorUserId: action.operatorUserId ?? operatorUserId,
                operatorEmail: action.operatorEmail,
                action: action.action,
                target: action.target,
                reason: action.reason,
                outcome,
                endedAt,
              }),
              recorded,
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "the operator log's listener failed; the action stands",
                cause,
              ),
            ),
          );
        });

      const record = <A, E, R>(
        entry: Entry,
        act: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | PersistenceError, R> =>
        Effect.gen(function* () {
          const action = yield* begin({
            operatorUserId: entry.operator.userId,
            operatorEmail: entry.operator.email,
            action: entry.action,
            target: entry.target,
            reason: entry.reason,
          });
          return yield* act.pipe(
            Effect.onExit((exit) =>
              finish(action, outcomeOf(exit), entry.operator.userId),
            ),
          );
        }).pipe(
          Effect.withSpan("OperatorLog.record", {
            attributes: { "durablehooks.operator.action": entry.action },
          }),
        );

      const signIn = <A, E, R>(
        email: string,
        attempt: Effect.Effect<A, E, R>,
        accountOf: (result: A) => Option.Option<UserId>,
        way: OperatorAction.SignInWay = "password",
      ): Effect.Effect<A, E | PersistenceError, R> =>
        Effect.gen(function* () {
          const action = yield* begin({
            operatorUserId: null,
            operatorEmail: email,
            action: OperatorAction.signInAction(way),
          });
          return yield* attempt.pipe(
            Effect.onExit((exit) => {
              if (Exit.isFailure(exit)) {
                return finish(action, outcomeOf(exit), null);
              }
              const account = accountOf(exit.value);
              return finish(
                action,
                Option.isSome(account) ? "succeeded" : "failed",
                Option.getOrNull(account),
              );
            }),
          );
        }).pipe(
          Effect.withSpan("OperatorLog.signIn", {
            attributes: {
              "durablehooks.operator.action": OperatorAction.signInAction(way),
            },
          }),
        );

      const list = Effect.fn("OperatorLog.list")(function* (
        query: {
          readonly limit: number;
          readonly before?: OperatorAction.OperatorActionId | undefined;
        } & LogFilter,
      ) {
        const limit = Math.min(Math.max(1, query.limit), maxPageSize);
        const operator =
          query.operator === undefined
            ? undefined
            : normalizeAddress(query.operator);
        // One more than asked for says whether another page exists.
        const rows = yield* repository.list({
          limit: limit + 1,
          before: query.before,
          operator: operator === "" ? undefined : operator,
          action: query.action,
          outcome: query.outcome,
          target: query.target,
        });
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        return {
          items,
          next: rows.length > limit && last ? last.id : null,
        };
      });

      return OperatorLog.of({ record, signIn, list });
    }),
  );
}
