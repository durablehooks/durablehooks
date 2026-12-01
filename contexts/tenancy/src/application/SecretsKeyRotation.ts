/**
 * Rotating the secrets key, as the control plane does it
 * (docs/signatures.md, "The secrets key's life"): what the service runs
 * with, and re-encrypting every environment's secrets under the version it
 * seals with, so an older version can be retired.
 *
 * Each environment keeps its secrets in its own store, so only asking each
 * store reaches them all. The walk is a page of the directory at a time, in
 * the order of the environments' identifiers, so a page can be asked for
 * after the last one: the control plane's app asks page after page, each a
 * request of its own, and no request does more than a page's work. An
 * environment made during a walk is sealed under the sealing version from
 * the start, so a walk that misses it misses nothing.
 *
 * Every step is harmless to repeat. A store re-encrypts only what is not
 * already under the sealing version, so a walk that stopped halfway is run
 * again from the start, and a second whole walk that re-encrypts nothing,
 * finds nothing unreadable and asks everyone is what says the older
 * version holds nothing any more. A store that was deleted holds nothing,
 * so it is done, not a failure.
 *
 * Asking what the service runs with is a read, so it is not logged. Each
 * page of the walk is a change, logged before it is done
 * (`secrets-key.reseal`) with the operator's reason: a walk of several
 * pages leaves one row per page, each with the same reason, and no target,
 * since a page names no one thing.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Result } from "effect";
import {
  type KeysInUse,
  type NotAsked,
  type NotAskedReason,
  type ResealPage,
  type UnreadableSecrets,
} from "../domain/KeyRotation.ts";
import type { Operator } from "../domain/Operator.ts";
import { ActionName, type Reason } from "../domain/OperatorAction.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { EnvironmentStore } from "./EnvironmentStore.ts";
import { OperatorLog } from "./OperatorLog.ts";

export const resealSecrets = ActionName.make("secrets-key.reseal");

/**
 * How many environments a page of the walk asks. With the directory's read,
 * the log's two writes and the caller's session, a page makes about 30
 * subrequests, well inside even the 50 a Worker on the free plan may make,
 * and each store's work is its own object's time, not this Worker's.
 */
export const resealPageSize = 25;

/** How many stores a page asks at once. */
export const resealConcurrency = 5;

/** How many environments are asked in turn what the service runs with. */
export const keysAskedAtMost = 3;

export class SecretsKeyRotation extends Context.Service<
  SecretsKeyRotation,
  {
    /**
     * The versions of the secrets key the service runs with, from the first
     * of the directory's environments that answers, and how many
     * environments there are. No environment, or none answering, is said,
     * not failed.
     */
    readonly keysInUse: (
      operator: Operator,
    ) => Effect.Effect<KeysInUse, PersistenceError>;

    /**
     * Asks the next page of environments, after `after` when given, to
     * re-encrypt their secrets under the sealing version, and says what
     * they did. An environment that could not be asked is in the answer,
     * never a failure of the page.
     */
    readonly reseal: (
      operator: Operator,
      input: {
        readonly after?: EnvironmentId | undefined;
        readonly reason: Reason;
      },
    ) => Effect.Effect<ResealPage, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/SecretsKeyRotation") {
  static readonly layer = Layer.effect(
    SecretsKeyRotation,
    Effect.gen(function* () {
      const environments = yield* EnvironmentRepository;
      const store = yield* EnvironmentStore;
      const log = yield* OperatorLog;

      const forOperator = (operator: Operator) =>
        Effect.annotateCurrentSpan(
          "durablehooks.operator.user",
          operator.userId,
        );

      const keysInUse = Effect.fn("SecretsKeyRotation.keysInUse")(function* (
        operator: Operator,
      ) {
        yield* forOperator(operator);
        const { total } = yield* environments.count();
        const ids = yield* environments.listIds({ limit: keysAskedAtMost });
        // Asked in turn: the first that answers is enough, since every
        // store runs in the one Worker.
        let asked = 0;
        let reason: NotAskedReason | undefined;
        for (const environmentId of ids) {
          const answer = yield* Effect.result(store.secretsKeys(environmentId));
          if (Result.isSuccess(answer)) {
            return {
              environments: total,
              reading: {
                _tag: "Answered" as const,
                environmentId,
                sealing: answer.success.sealing,
                keys: answer.success.keys,
              },
            };
          }
          // One deleted since the directory was read was never there.
          if (answer.failure._tag === "EnvironmentStoreUnavailable") {
            asked += 1;
            reason = answer.failure.reason;
          }
        }
        return {
          environments: total,
          reading:
            reason === undefined
              ? { _tag: "NoEnvironment" as const }
              : { _tag: "Unanswered" as const, asked, reason },
        };
      });

      const reseal = Effect.fn("SecretsKeyRotation.reseal")(function* (
        operator: Operator,
        input: {
          readonly after?: EnvironmentId | undefined;
          readonly reason: Reason;
        },
      ) {
        yield* forOperator(operator);
        return yield* log.record(
          { operator, action: resealSecrets, reason: input.reason },
          Effect.gen(function* () {
            // One more than a page says whether another follows.
            const ids = yield* environments.listIds({
              after: input.after,
              limit: resealPageSize + 1,
            });
            const page = ids.slice(0, resealPageSize);
            const answers = yield* Effect.forEach(
              page,
              (environmentId) =>
                Effect.map(
                  Effect.result(store.resealSecrets(environmentId)),
                  (answer) => ({ environmentId, answer }),
                ),
              { concurrency: resealConcurrency },
            );
            let resealed = 0;
            const unreadable: Array<UnreadableSecrets> = [];
            const notAsked: Array<NotAsked> = [];
            for (const { environmentId, answer } of answers) {
              if (Result.isSuccess(answer)) {
                resealed += answer.success.resealed;
                if (answer.success.unreadable > 0) {
                  unreadable.push({
                    environmentId,
                    count: answer.success.unreadable,
                  });
                }
              } else if (
                answer.failure._tag === "EnvironmentStoreUnavailable"
              ) {
                notAsked.push({ environmentId, reason: answer.failure.reason });
              }
              // A deleted store holds nothing: it is done.
            }
            const last = page.at(-1);
            return {
              asked: page.length,
              resealed,
              unreadable,
              notAsked,
              next: ids.length > resealPageSize && last ? last : null,
            } satisfies ResealPage;
          }),
        );
      });

      return SecretsKeyRotation.of({ keysInUse, reseal });
    }),
  );
}
