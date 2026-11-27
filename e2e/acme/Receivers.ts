/**
 * The customer platform's side of Acme: named receivers that record every
 * request they are sent and answer as they were scripted to.
 *
 * State is in memory. It is a `SubscriptionRef`, so a caller waiting for N
 * requests is woken by the request that makes N instead of polling.
 */
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Layer,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Behavior, Everything, Received, ReceivedPage } from "./Wire.ts";

interface Receiver {
  readonly behavior: Behavior;
  readonly requests: ReadonlyArray<Received>;
}

type State = Readonly<Record<string, Receiver>>;

/** How to answer one request, decided when it is recorded. */
export type Plan =
  | {
      readonly _tag: "Answer";
      readonly status: number;
      readonly body: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly delayMs: number;
    }
  | { readonly _tag: "Hang"; readonly released: Effect.Effect<void> }
  | { readonly _tag: "Drop" };

const unscripted: Receiver = { behavior: {}, requests: [] };

const planFor = (
  behavior: Behavior,
  number: number,
  released: Effect.Effect<void>,
): Plan => {
  if (behavior.failFirst !== undefined && number <= behavior.failFirst) {
    return {
      _tag: "Answer",
      status: behavior.failStatus ?? 500,
      body: `failing as asked (${number} of ${behavior.failFirst})`,
      headers: {},
      delayMs: behavior.delayMs ?? 0,
    };
  }
  if (behavior.hang === true) {
    return { _tag: "Hang", released };
  }
  if (behavior.drop === true) {
    return { _tag: "Drop" };
  }
  return {
    _tag: "Answer",
    status: behavior.status ?? 200,
    body: behavior.body ?? "ok",
    headers: behavior.headers ?? {},
    delayMs: behavior.delayMs ?? 0,
  };
};

export class Receivers extends Context.Service<
  Receivers,
  {
    /** Keeps a request, and says how to answer it. */
    readonly record: (
      receiver: string,
      request: Omit<Received, "receiver" | "number" | "receivedAt">,
    ) => Effect.Effect<{ readonly received: Received; readonly plan: Plan }>;
    readonly script: (
      receiver: string,
      behavior: Behavior,
    ) => Effect.Effect<void>;
    /** What a receiver was sent, waiting up to `timeoutMs` for `wait` requests. */
    readonly received: (
      receiver: string,
      wait: number,
      timeoutMs: number,
    ) => Effect.Effect<ReceivedPage>;
    readonly everything: Effect.Effect<Everything>;
    /** Forgets every receiver, and lets go of requests left hanging. */
    readonly reset: Effect.Effect<void>;
  }
>()("e2e/acme/Receivers") {
  static readonly layer = Layer.effect(
    Receivers,
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<State>({});
      const hangs = yield* Ref.make(yield* Deferred.make<void>());

      const record = Effect.fn("Receivers.record")(function* (
        receiver: string,
        request: Omit<Received, "receiver" | "number" | "receivedAt">,
      ) {
        const now = yield* DateTime.now;
        const released = Deferred.await(yield* Ref.get(hangs));
        return yield* SubscriptionRef.modify(state, (current) => {
          const before = current[receiver] ?? unscripted;
          const received: Received = {
            ...request,
            receiver,
            number: before.requests.length + 1,
            receivedAt: DateTime.formatIso(now),
          };
          const plan = planFor(before.behavior, received.number, released);
          return [
            { received, plan },
            {
              ...current,
              [receiver]: {
                ...before,
                requests: [...before.requests, received],
              },
            },
          ];
        });
      });

      const script = (receiver: string, behavior: Behavior) =>
        SubscriptionRef.update(state, (current) => ({
          ...current,
          [receiver]: { ...(current[receiver] ?? unscripted), behavior },
        }));

      const pageOf = (current: State, receiver: string, wait: number) => {
        const requests = current[receiver]?.requests ?? [];
        return {
          receiver,
          count: requests.length,
          complete: requests.length >= wait,
          requests,
        };
      };

      const received = (receiver: string, wait: number, timeoutMs: number) =>
        SubscriptionRef.changes(state).pipe(
          Stream.map((current) => pageOf(current, receiver, wait)),
          Stream.filter((page) => page.complete),
          Stream.runHead,
          Effect.timeoutOption(timeoutMs),
          Effect.flatMap((found) =>
            found._tag === "Some" && found.value._tag === "Some"
              ? Effect.succeed(found.value.value)
              : Effect.map(SubscriptionRef.get(state), (current) =>
                  pageOf(current, receiver, wait),
                ),
          ),
        );

      const everything = Effect.map(SubscriptionRef.get(state), (current) => ({
        receivers: Object.entries(current).map(([receiver, value]) => ({
          receiver,
          behavior: value.behavior,
          requests: value.requests,
        })),
      }));

      const reset = Effect.gen(function* () {
        const next = yield* Deferred.make<void>();
        const previous = yield* Ref.getAndSet(hangs, next);
        yield* Deferred.succeed(previous, undefined);
        yield* SubscriptionRef.set(state, {});
      });

      return Receivers.of({ record, script, received, everything, reset });
    }),
  );
}
