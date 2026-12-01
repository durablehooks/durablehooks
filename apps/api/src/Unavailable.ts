/**
 * When the API says 503, "try again": only when asking again could help.
 *
 * A store failing is one of two things. Either it could not be reached for
 * a moment, and the same request will most likely work in a second, or it
 * refused the request for a reason that will not pass (a broken
 * constraint, a row that does not decode), and the same request will fail
 * the same way. The first is `ServiceUnavailable`, which the API answers
 * with 503 and `RetryAfter` with a time to wait, and `dh` asks again when
 * the request is safe to repeat. The second is our bug: logged, and a 500.
 *
 * - `EnvironmentUnreachable` is always the first: the call never got an
 *   answer from the object, which was being started, moved or reset.
 * - `SecretsKeyUnavailable` (and alerts' `AlertsKeyUnavailable`) is always
 *   the first too: the object could not
 *   read the key secrets are encrypted with from the Secrets Store, and
 *   did nothing for it. The next call reads it again.
 * - A `PersistenceError` is the first only when the control database was
 *   unavailable (`TransientFailure.isUnavailable`), after its own retries.
 *
 * A `PersistenceError` from an environment's object is the second, on
 * purpose. The object's storage is its own SQLite, in the same process:
 * nothing transient stands between them, and what does pass (the object
 * reset, the call lost) arrives as `EnvironmentUnreachable` instead. It
 * could not be told apart anyway: it crosses the RPC boundary as the JSON
 * form of its Schema, and its cause arrives as plain data, not the class
 * `isUnavailable` looks for.
 */
import { ServiceUnavailable } from "@durablehooks/api/Api";
import * as TransientFailure from "@durablehooks/d1/TransientFailure";
import type { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import type { AlertsKeyUnavailable } from "@durablehooks/alerts/application/Cipher";
import { Effect, Predicate } from "effect";

/** The ways a store can fail to answer. */
export type StoreFailure =
  | PersistenceError
  | EnvironmentUnreachable
  | SecretsKeyUnavailable
  | AlertsKeyUnavailable;

const isStoreFailure = (error: unknown): error is StoreFailure =>
  Predicate.isTagged(error, "PersistenceError") ||
  Predicate.isTagged(error, "EnvironmentUnreachable") ||
  Predicate.isTagged(error, "SecretsKeyUnavailable") ||
  Predicate.isTagged(error, "AlertsKeyUnavailable");

/** Whether asking again, a moment later, could get a store's answer. */
export const mayAskAgain = (error: StoreFailure): boolean =>
  error._tag === "EnvironmentUnreachable" ||
  error._tag === "SecretsKeyUnavailable" ||
  error._tag === "AlertsKeyUnavailable" ||
  TransientFailure.isUnavailable(error);

/** What a caller told to try again is told. */
export const serviceUnavailable = () =>
  new ServiceUnavailable({
    message: "The service could not be reached. Try again.",
  });

/**
 * Reports a store that could not answer for now as `ServiceUnavailable`,
 * makes any other store failure a defect (a 500), and leaves every other
 * error as it is.
 */
export const unavailable = <A, E, R>(
  call: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, StoreFailure> | ServiceUnavailable, R> =>
  Effect.catch(
    call,
    (
      error,
    ): Effect.Effect<never, Exclude<E, StoreFailure> | ServiceUnavailable> => {
      if (!isStoreFailure(error)) {
        return Effect.fail(error as Exclude<E, StoreFailure>);
      }
      return mayAskAgain(error)
        ? Effect.logError("a store was unavailable", error).pipe(
            Effect.andThen(Effect.fail(serviceUnavailable())),
          )
        : Effect.logError("a store failed", error).pipe(
            Effect.andThen(Effect.die(error)),
          );
    },
  );
