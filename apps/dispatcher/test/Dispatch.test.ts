/**
 * What becomes of each message the dispatcher takes off the queue: acked
 * once there is nothing left to do for it, retried while there is, and
 * dropped when it is not one of ours. Every message is settled, whatever
 * happens to it.
 */
import { describe, expect } from "bun:test";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import type { RecordAttemptInput } from "@durablehooks/delivery/application/RecordAttemptInput";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentGone } from "@durablehooks/environment/Environment";
import { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option } from "effect";
import * as Dispatch from "../src/Dispatch.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const job = new DispatchJob({
  deliveryId,
  requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  url: "https://acme.test/hooks",
  timeoutSeconds: 10,
  method: "POST",
  headers: {},
  body: new Uint8Array(),
});

const sent: Omit<RecordAttemptInput, "deliveryId"> = {
  startedAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
  durationMillis: 12,
  outcome: new Responded({
    status: 200,
    contentType: null,
    bodyExcerpt: new Uint8Array(),
  }),
};

const unreachable = new EnvironmentUnreachable({
  environmentId,
  cause: new Error("Network connection lost."),
});

type Claim = Effect.Effect<
  Option.Option<DispatchJob>,
  EnvironmentUnreachable | EnvironmentGone | SigningUnavailable
>;

/**
 * Hands one message to the dispatcher, with an environment that answers a
 * claim with `claim`, and says how the message was settled and what was
 * recorded.
 */
const settle = (
  body: unknown,
  claim: Claim,
  record: Effect.Effect<
    void,
    EnvironmentUnreachable | EnvironmentGone
  > = Effect.void,
) =>
  Effect.gen(function* () {
    const settled: Array<string> = [];
    const recorded: Array<RecordAttemptInput> = [];
    let sends = 0;
    const handle = Dispatch.make({
      environment: () => ({
        claimDelivery: () => claim,
        recordAttempt: (input) =>
          Effect.sync(() => recorded.push(input)).pipe(Effect.andThen(record)),
      }),
      send: () => Effect.sync(() => sends++).pipe(Effect.as(sent)),
    });
    yield* handle({
      body,
      ack: () => settled.push("ack"),
      retry: () => settled.push("retry"),
    });
    return { settled, recorded, sends };
  });

const message = { environmentId, deliveryId };

describe("Dispatch", () => {
  it.effect("drops a message that is not one of ours", () =>
    Effect.gen(function* () {
      const { settled } = yield* settle(
        { environmentId: "nope" },
        Effect.die("never claimed"),
      );
      expect(settled).toEqual(["ack"]);
    }),
  );

  it.effect("acks when there is nothing to claim", () =>
    Effect.gen(function* () {
      const { settled, recorded } = yield* settle(
        message,
        Effect.succeed(Option.none()),
      );
      expect(settled).toEqual(["ack"]);
      expect(recorded).toEqual([]);
    }),
  );

  it.effect(
    "drops a message for a deleted environment: it has nothing to send",
    () =>
      Effect.gen(function* () {
        const { settled, recorded } = yield* settle(
          message,
          Effect.fail(new EnvironmentGone({})),
        );
        expect(settled).toEqual(["ack"]);
        expect(recorded).toEqual([]);
      }),
  );

  it.effect("acks once the attempt is recorded", () =>
    Effect.gen(function* () {
      const { settled, recorded } = yield* settle(
        message,
        Effect.succeed(Option.some(job)),
      );
      expect(recorded).toEqual([{ deliveryId, ...sent }]);
      expect(settled).toEqual(["ack"]);
      // The assertion below rests on this one: sends are counted.
      expect(
        (yield* settle(message, Effect.succeed(Option.some(job)))).sends,
      ).toBe(1);
    }),
  );

  it.effect(
    "retries, and sends nothing, when the delivery could not be signed",
    () =>
      Effect.gen(function* () {
        const { settled, recorded, sends } = yield* settle(
          message,
          Effect.fail(
            new SigningUnavailable({
              deliveryId,
              message: "The delivery could not be signed.",
            }),
          ),
        );
        expect(settled).toEqual(["retry"]);
        expect(recorded).toEqual([]);
        expect(sends).toBe(0);
      }),
  );

  it.effect("retries when the environment could not be reached", () =>
    Effect.gen(function* () {
      expect(
        (yield* settle(message, Effect.fail(unreachable))).settled,
      ).toEqual(["retry"]);
      expect(
        (yield* settle(
          message,
          Effect.succeed(Option.some(job)),
          Effect.fail(unreachable),
        )).settled,
      ).toEqual(["retry"]);
    }),
  );

  it.effect("retries on a defect, instead of failing the batch", () =>
    Effect.gen(function* () {
      const { settled } = yield* settle(
        message,
        Effect.die(new Error("a bug")),
      );
      expect(settled).toEqual(["retry"]);
    }),
  );
});
