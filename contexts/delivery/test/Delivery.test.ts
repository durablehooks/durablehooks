/** The rules of a delivery's life that need no database to check. */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Schema } from "effect";
import { Attempt, Responded, Unreachable } from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import {
  claimLease,
  Delivery,
  machineDidNotTake,
  maxRequeueDelay,
  maxWaitForMachine,
  noMachineListening,
  requeueAfter,
} from "../src/domain/Delivery.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { RequestId } from "../src/domain/RequestId.ts";

const DeliveryJson = Schema.toCodecJson(Delivery);

const createdAt = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
const later = (duration: Duration.Input) =>
  DateTime.addDuration(createdAt, duration);

const delivery = Delivery.create({
  id: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  source: "stripe",
  target: {
    destination: "billing",
    url: "https://example.com/hooks",
    timeoutSeconds: 30,
    via: "dispatch",
  },
  at: createdAt,
});

/** The same delivery, for a machine running `dh listen` to send. */
const forMachine = Delivery.create({
  id: delivery.id,
  environmentId: delivery.environmentId,
  requestId: delivery.requestId,
  source: "stripe",
  target: {
    destination: "app",
    url: "http://localhost:3000/hooks",
    timeoutSeconds: 30,
    via: "listen",
  },
  at: createdAt,
});

const attemptWith = (outcome: Attempt["outcome"]) =>
  new Attempt({
    id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    deliveryId: delivery.id,
    number: 1,
    startedAt: createdAt,
    durationMillis: 12,
    outcome,
  });

describe("Delivery", () => {
  test("a new delivery is pending, unclaimed, and due a check soon", () => {
    expect(delivery.status).toBe("pending");
    expect(delivery.claimedUntil).toBeNull();
    expect(delivery.dueAt).toEqual(later(requeueAfter));
    expect(delivery.isClaimable(createdAt)).toBe(true);
    expect(delivery.isDue(createdAt)).toBe(false);
    expect(delivery.isDue(later(requeueAfter))).toBe(true);
  });

  test("a claim keeps other dispatchers and the sweep away until it lapses", () => {
    const claimed = delivery.claimed(later("1 second"));
    const lapsesAt = later(Duration.sum(Duration.seconds(1), claimLease));

    expect(claimed.claimedUntil).toEqual(lapsesAt);
    expect(claimed.dueAt).toEqual(lapsesAt);
    expect(claimed.isClaimable(later("2 seconds"))).toBe(false);
    expect(claimed.isDue(later(requeueAfter))).toBe(false);
    expect(claimed.isClaimable(lapsesAt)).toBe(true);
    expect(claimed.isDue(lapsesAt)).toBe(true);
  });

  test("a claim never brings the next check forward", () => {
    const farOff = later("1 hour");
    const waiting = new Delivery({ ...delivery, dueAt: farOff });

    expect(waiting.claimed(createdAt).dueAt).toEqual(farOff);
  });

  test("the wait until the next time on the queue is the delivery's age, within limits", () => {
    const waitAt = (age: Duration.Input) => {
      const now = later(age);
      const next = delivery.requeued(now).dueAt;
      return next === null ? null : DateTime.distance(now, next);
    };

    expect(waitAt("5 seconds")).toEqual(requeueAfter);
    expect(waitAt("4 minutes")).toEqual(Duration.minutes(4));
    expect(waitAt("3 hours")).toEqual(maxRequeueDelay);
  });

  test("an attempt settles the delivery and ends its schedule", () => {
    const claimed = delivery.claimed(createdAt);
    const delivered = claimed.afterAttempt(
      attemptWith(
        new Responded({
          status: 204,
          contentType: null,
          bodyExcerpt: new Uint8Array(),
        }),
      ),
      later("1 second"),
    );
    const failed = claimed.afterAttempt(
      attemptWith(new Unreachable({ reason: "connection refused" })),
      later("1 second"),
    );

    expect([delivered.status, delivered.responseStatus]).toEqual([
      "delivered",
      204,
    ]);
    expect([failed.status, failed.responseStatus]).toEqual(["failed", null]);
    for (const settled of [delivered, failed]) {
      expect(settled.dueAt).toBeNull();
      expect(settled.claimedUntil).toBeNull();
      expect(settled.isClaimable(later("1 day"))).toBe(false);
      expect(settled.isDue(later("1 day"))).toBe(false);
    }
  });

  test("a delivery keeps who sends it, and one built without saying is the dispatcher's", () => {
    const { via: _via, ...fields } = delivery;

    expect(delivery.via).toBe("dispatch");
    expect(forMachine.via).toBe("listen");
    expect(new Delivery(fields).via).toBe("dispatch");
  });

  test("when due, the dispatcher's delivery goes on the queue again, whoever is listening", () => {
    for (const listening of [false, true]) {
      expect(delivery.whenDue(later(requeueAfter), listening)).toEqual({
        _tag: "Requeue",
      });
      expect(delivery.whenDue(later("3 hours"), listening)).toEqual({
        _tag: "Requeue",
      });
    }
  });

  test("when due with nobody listening, a machine's delivery waits for a machine until its hour is up", () => {
    const until = later(maxWaitForMachine);

    expect(Duration.toMinutes(maxWaitForMachine)).toBe(60);
    for (const age of [
      requeueAfter,
      Duration.minutes(30),
      Duration.minutes(59),
    ]) {
      expect(forMachine.whenDue(later(age), false)).toEqual({
        _tag: "WaitForMachine",
        until,
      });
    }

    const waiting = forMachine.waitingForMachine(until);
    expect(waiting.dueAt).toEqual(until);
    expect(waiting.isPending).toBe(true);
    expect(waiting.isDue(later("59 minutes"))).toBe(false);
    expect(waiting.isDue(until)).toBe(true);
  });

  test("when due with a machine listening, it is looked at again as a requeued delivery is, never past its hour", () => {
    const cases: ReadonlyArray<readonly [Duration.Input, Duration.Input]> = [
      // age when due, then when it is looked at again
      [requeueAfter, Duration.seconds(60)],
      [Duration.seconds(60), Duration.seconds(120)],
      [Duration.minutes(8), Duration.minutes(16)],
      [Duration.minutes(30), Duration.minutes(45)],
      // 15 more minutes would be past the hour: the hour it is.
      [Duration.minutes(50), maxWaitForMachine],
      [Duration.seconds(59 * 60 + 59), maxWaitForMachine],
    ];
    for (const [age, next] of cases) {
      expect(forMachine.whenDue(later(age), true)).toEqual({
        _tag: "OfferedToMachine",
        until: later(next),
      });
    }
    // The same wait a delivery for the dispatcher is given.
    expect(forMachine.whenDue(later(Duration.minutes(8)), true)).toMatchObject({
      until: delivery.requeued(later("8 minutes")).dueAt,
    });
  });

  test("when due an hour or more after it was created, a machine's delivery is given up, saying whether a machine was there", () => {
    for (const age of [maxWaitForMachine, Duration.hours(2)]) {
      expect(forMachine.whenDue(later(age), false)).toEqual({
        _tag: "GiveUp",
        reason: noMachineListening,
      });
      expect(forMachine.whenDue(later(age), true)).toEqual({
        _tag: "GiveUp",
        reason: machineDidNotTake,
      });
    }
    expect(noMachineListening).toBe("No machine was listening.");
    expect(machineDidNotTake).toBe(
      "A machine was listening, and did not take it in time.",
    );
  });

  test("a machine's claim keeps the sweep away until it lapses, even past the hour", () => {
    const claimedAt = later(Duration.seconds(59 * 60 + 30));
    const claimed = forMachine
      .waitingForMachine(later(maxWaitForMachine))
      .claimed(claimedAt);
    const lapsesAt = DateTime.addDuration(claimedAt, claimLease);

    expect(claimed.isDue(later(maxWaitForMachine))).toBe(false);
    expect(claimed.isDue(lapsesAt)).toBe(true);
    expect(claimed.whenDue(lapsesAt, true)).toEqual({
      _tag: "GiveUp",
      reason: machineDidNotTake,
    });
  });

  test("a machine may take its delivery while it is pending, unheld and inside its hour", () => {
    const end = later(maxWaitForMachine);
    const justBefore = DateTime.subtractDuration(end, Duration.millis(1));

    expect(forMachine.isTakeable(createdAt)).toBe(true);
    expect(forMachine.isTakeable(justBefore)).toBe(true);
    expect(forMachine.isTakeable(end)).toBe(false);
    // Not the dispatcher's, however long it has waited.
    expect(delivery.isTakeable(createdAt)).toBe(false);
    // Not one another machine holds, until the hold lapses.
    const held = forMachine.claimed(createdAt);
    expect(held.isTakeable(later("1 second"))).toBe(false);
    expect(held.isTakeable(later(claimLease))).toBe(true);
    // Nor one whose hold lapses after its hour: the sweep gives that up.
    const heldLate = forMachine.claimed(
      DateTime.subtractDuration(end, Duration.seconds(30)),
    );
    expect(
      heldLate.isTakeable(later(Duration.sum(maxWaitForMachine, claimLease))),
    ).toBe(false);
    // Nor a settled one.
    const settled = forMachine.afterAttempt(
      attemptWith(new Unreachable({ reason: "connection refused" })),
      later("1 second"),
    );
    expect(settled.isTakeable(later("2 seconds"))).toBe(false);
  });

  test("a delivery cannot be made, nor read, in a state it could never be in", () => {
    const settled = delivery.afterAttempt(
      attemptWith(
        new Responded({
          status: 200,
          contentType: null,
          bodyExcerpt: new Uint8Array(),
        }),
      ),
      later("1 second"),
    );
    const soon = DateTime.formatIso(later("1 minute"));
    /** Why the JSON form of `base`, changed so, is refused. */
    const refusal = (base: Delivery, change: Record<string, unknown>) =>
      String(
        Schema.decodeUnknownExit(DeliveryJson)(
          Object.assign({}, Schema.encodeSync(DeliveryJson)(base), change),
        ),
      );

    expect(refusal(delivery, { dueAt: null })).toContain(
      "a pending delivery has a dueAt",
    );
    expect(refusal(delivery, { completedAt: soon })).toContain(
      "a pending delivery has no completedAt",
    );
    expect(refusal(delivery, { attemptCount: 1 })).toContain(
      "a pending delivery has had no attempt",
    );
    expect(refusal(settled, { attemptCount: 0 })).toContain(
      "a settled delivery has had an attempt",
    );
    expect(refusal(settled, { completedAt: null })).toContain(
      "a settled delivery has a completedAt",
    );
    expect(refusal(settled, { dueAt: soon })).toContain(
      "a settled delivery has no dueAt",
    );
    expect(refusal(settled, { claimedUntil: soon })).toContain(
      "a settled delivery is not claimed",
    );
    // Made directly, the same rules hold.
    expect(() => new Delivery({ ...delivery, dueAt: null })).toThrow();
    expect(() => new Delivery({ ...settled, attemptCount: 0 })).toThrow();
    expect(() => new Delivery({ ...delivery, attemptCount: -1 })).toThrow();
  });
});
