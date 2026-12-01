/**
 * What the alerter does with each message: sent is acked; refused is acked
 * and dropped at warning level; not sent now is tried again, each wait
 * twice the last, and dropped at warning level once out of tries; a
 * message that is not an alert is acked. Nothing is logged as an error but
 * a message that is not ours.
 */
import { describe, expect, test } from "bun:test";
import { AlertMessage } from "@durablehooks/alerts/domain/Alert";
import { AlertId } from "@durablehooks/alerts/domain/AlertId";
import {
  NotSentNow,
  Refused,
} from "@durablehooks/alerts/application/SendFailures";
import { AlertQueueMessage } from "@durablehooks/environment/AlertQueueResource";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Logger, Ref, Schema } from "effect";
import * as Messages from "../src/Messages.ts";

const body = Schema.encodeSync(AlertQueueMessage)(
  new AlertMessage({
    id: AlertId.make("alr_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    channel: "webhook",
    at: DateTime.makeUnsafe(0),
    alert: { _tag: "Test" },
  }),
);

/** A message, and what was done with it. */
const messageOf = (payload: unknown, attempts = 1) => {
  const done: Array<string> = [];
  const message: Messages.Message = {
    id: "msg-1",
    body: payload,
    attempts,
    ack: () => done.push("ack"),
    retry: ({ delaySeconds }) => done.push(`retry ${delaySeconds}`),
  };
  return { message, done };
};

/** Runs a message with `outcome`, keeping the levels of what was logged. */
const run = (
  payload: unknown,
  outcome: Effect.Effect<void, NotSentNow | Refused>,
  attempts = 1,
) =>
  Effect.gen(function* () {
    const levels = yield* Ref.make<ReadonlyArray<string>>([]);
    const { message, done } = messageOf(payload, attempts);
    const logger = Logger.make((options) => {
      Effect.runSync(Ref.update(levels, (all) => [...all, options.logLevel]));
    });
    yield* Messages.make(() => outcome)(message).pipe(
      Effect.provide(Logger.layer([logger])),
    );
    return { done, levels: yield* Ref.get(levels) };
  });

describe("Messages", () => {
  test("waits twice as long each try", () => {
    expect([1, 2, 3, 4, 5].map(Messages.retryDelaySeconds)).toEqual([
      15, 30, 60, 120, 240,
    ]);
  });

  it.effect("acks what was sent", () =>
    Effect.gen(function* () {
      expect(yield* run(body, Effect.void)).toEqual({
        done: ["ack"],
        levels: [],
      });
    }),
  );

  it.effect("drops what was refused, at warning level", () =>
    Effect.gen(function* () {
      expect(
        yield* run(body, Effect.fail(new Refused({ reason: "answered 404" }))),
      ).toEqual({ done: ["ack"], levels: ["Warn"] });
    }),
  );

  it.effect(
    "tries again what was not sent now, and drops it once out of tries",
    () =>
      Effect.gen(function* () {
        const later = Effect.fail(new NotSentNow({ reason: "answered 503" }));
        expect(yield* run(body, later, 2)).toEqual({
          done: ["retry 30"],
          levels: ["Warn"],
        });
        expect(yield* run(body, later, Messages.maxRetries + 1)).toEqual({
          done: ["ack"],
          levels: ["Warn"],
        });
      }),
  );

  it.effect("acks a message that is not an alert", () =>
    Effect.gen(function* () {
      expect(yield* run({ nope: true }, Effect.void)).toEqual({
        done: ["ack"],
        levels: ["Error"],
      });
    }),
  );
});
