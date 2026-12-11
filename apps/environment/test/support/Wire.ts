/**
 * The boundary between a Worker and the environment object, in process: a
 * stub for `EnvironmentClient.make` that carries each call to the core's
 * handler as the runtime carries it.
 *
 * - Every argument is structured-cloned on the way in, and every result on
 *   the way out, so a class instance that would not survive the runtime
 *   does not survive here (`DataCloneError`, then `RpcCallError`).
 * - A typed failure crosses as Alchemy sends it, `{ _tag, error }` with the
 *   error made plain data (`encodeRpcError`), and is made an error again
 *   only if the object declares it (`environmentErrors`), with Alchemy's
 *   own reviver. A failure that does not clone, and a defect, arrive as
 *   `RpcCallError`, which `EnvironmentClient` renames
 *   `EnvironmentUnreachable`.
 * - One call at a time: each runs whole before the next starts. The
 *   runtime lets calls interleave where the object awaits I/O, but the
 *   core's writes are each a transaction of their own, so a test of what
 *   one call decides does not depend on it.
 */
import {
  decodeRpcResult,
  encodeRpcError,
  ErrorTag,
  makeRpcErrorReviver,
  RpcCallError,
} from "alchemy/Rpc";
import { Cause, Effect, Exit, type Semaphore } from "effect";
import type { HttpServerRequest } from "effect/http";
import type { EnvironmentStub } from "../../src/EnvironmentClient.ts";
import { environmentErrors } from "../../src/EnvironmentErrors.ts";

const revive = makeRpcErrorReviver(environmentErrors);

/** A copy as the runtime would carry it; what does not clone fails. */
const cloned = (method: string, value: unknown) =>
  Effect.try({
    try: () => structuredClone(value),
    catch: (cause) => new RpcCallError({ method, cause }),
  });

/** The core's handlers, as the stub calls them. */
export type Handlers = Readonly<
  Record<
    string,
    (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>
  >
>;

/**
 * Carries one call across: the arguments cloned in, the handler run under
 * `gate`, and its result, failure or defect carried back as the runtime
 * carries it.
 */
export const call = (
  gate: Semaphore.Semaphore,
  method: string,
  run: (args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>,
  args: ReadonlyArray<unknown>,
): Effect.Effect<unknown, unknown> =>
  Effect.gen(function* () {
    const sent = yield* cloned(method, args);
    const exit = yield* gate.withPermits(1)(
      Effect.exit(Effect.suspend(() => run(sent as ReadonlyArray<unknown>))),
    );
    if (Exit.isSuccess(exit)) {
      return yield* cloned(method, exit.value);
    }
    const failed = exit.cause.reasons.find(Cause.isFailReason);
    if (failed !== undefined) {
      const envelope = yield* cloned(method, {
        _tag: ErrorTag,
        error: encodeRpcError(failed.error),
      });
      return yield* decodeRpcResult(envelope, revive);
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      return yield* Effect.interrupt;
    }
    const died = exit.cause.reasons.find(Cause.isDieReason);
    return yield* new RpcCallError({
      method,
      cause: died?.defect ?? Cause.pretty(exit.cause),
    });
  });

/**
 * The stub `EnvironmentClient.make` is given: each of the object's calls,
 * and `fetch`, which runs the core's own `fetch` with the request.
 */
export const stub = (
  gate: Semaphore.Semaphore,
  handlers: Handlers & {
    readonly fetch: Effect.Effect<
      unknown,
      unknown,
      HttpServerRequest.HttpServerRequest
    >;
  },
  provideRequest: (
    request: HttpServerRequest.HttpServerRequest,
  ) => <A, E>(
    effect: Effect.Effect<A, E, HttpServerRequest.HttpServerRequest>,
  ) => Effect.Effect<A, E>,
): EnvironmentStub =>
  new Proxy(
    {},
    {
      get: (_target, method) => {
        if (typeof method !== "string") {
          return undefined;
        }
        if (method === "fetch") {
          return (request: HttpServerRequest.HttpServerRequest) =>
            gate.withPermits(1)(provideRequest(request)(handlers.fetch));
        }
        const handler = handlers[method];
        if (handler === undefined) {
          return undefined;
        }
        return (...args: ReadonlyArray<unknown>) =>
          call(gate, method, (sent) => handler(...sent), args);
      },
    },
  ) as EnvironmentStub;
