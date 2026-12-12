/**
 * What becomes of each message the dispatcher takes off the queue: acked
 * once there is nothing left to do for it, retried while there is, and
 * dropped when it is not one of ours. Every message is settled, whatever
 * happens to it. A job whose URL is refused is never sent, and its attempt
 * says why.
 */
import { describe, expect } from "bun:test";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import type { RecordAttemptInput } from "@durablehooks/delivery/application/RecordAttemptInput";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { Responded, Unreachable } from "@durablehooks/delivery/domain/Attempt";
import { notSent } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import * as Dispatch from "../src/Dispatch.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const claimId = ClaimId.make("clm_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const job = new DispatchJob({
  claimId,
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

/** Refuses nothing: the job's `.test` name is the tests' own. */
const refuseNothing = () => Option.none<string>();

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
    EnvironmentUnreachable | EnvironmentGone | DeliveryNotFound
  > = Effect.void,
  refuse: (url: string) => Option.Option<string> = refuseNothing,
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
      refuse,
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
      expect(recorded).toEqual([{ deliveryId, claimId, ...sent }]);
      expect(settled).toEqual(["ack"]);
      // The assertion below rests on this one: sends are counted.
      expect(
        (yield* settle(message, Effect.succeed(Option.some(job)))).sends,
      ).toBe(1);
    }),
  );

  it.effect(
    "acks an attempt for a delivery no longer there: retention deleted it once settled",
    () =>
      Effect.gen(function* () {
        const { settled, recorded } = yield* settle(
          message,
          Effect.succeed(Option.some(job)),
          Effect.fail(new DeliveryNotFound({ id: deliveryId })),
        );
        expect(recorded).toEqual([{ deliveryId, claimId, ...sent }]);
        expect(settled).toEqual(["ack"]);
      }),
  );

  it.effect("sends nothing to a URL it refuses, records why, and acks", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-28T12:00:00Z")),
      );
      const asked: Array<string> = [];
      const { settled, recorded, sends } = yield* settle(
        message,
        Effect.succeed(Option.some(job)),
        Effect.void,
        (url) => {
          asked.push(url);
          return Option.some("It is somewhere the cloud does not send.");
        },
      );
      expect(asked).toEqual([job.url]);
      expect(sends).toBe(0);
      expect(recorded).toEqual([
        {
          deliveryId,
          claimId,
          startedAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
          durationMillis: 0,
          outcome: new Unreachable({
            reason: notSent("It is somewhere the cloud does not send."),
          }),
        },
      ]);
      expect(settled).toEqual(["ack"]);
    }),
  );

  it.effect("sends to a URL it does not refuse, as ever", () =>
    Effect.gen(function* () {
      const { settled, recorded, sends } = yield* settle(
        message,
        Effect.succeed(Option.some(job)),
        Effect.void,
        (url) =>
          url === job.url ? Option.none() : Option.some("not this one"),
      );
      expect(sends).toBe(1);
      expect(recorded).toEqual([{ deliveryId, claimId, ...sent }]);
      expect(settled).toEqual(["ack"]);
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
