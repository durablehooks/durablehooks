/** The rules of a delivery's life that need no database to check. */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration } from "effect";
import { Attempt, Responded, Unreachable } from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import {
  claimLease,
  Delivery,
  maxRequeueDelay,
  maxWaitForMachine,
  requeueAfter,
} from "../src/domain/Delivery.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { RequestId } from "../src/domain/RequestId.ts";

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

  test("when due, the dispatcher's delivery goes on the queue again", () => {
    expect(delivery.whenDue(later(requeueAfter))).toEqual({ _tag: "Requeue" });
    expect(delivery.whenDue(later("3 hours"))).toEqual({ _tag: "Requeue" });
  });

  test("when due, a machine's delivery waits for a machine until its hour is up", () => {
    const until = later(maxWaitForMachine);

    expect(Duration.toMinutes(maxWaitForMachine)).toBe(60);
    for (const age of [
      requeueAfter,
      Duration.minutes(30),
      Duration.minutes(59),
    ]) {
      expect(forMachine.whenDue(later(age))).toEqual({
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

  test("when due an hour or more after it was created, a machine's delivery is given up", () => {
    expect(forMachine.whenDue(later(maxWaitForMachine))).toEqual({
      _tag: "GiveUp",
    });
    expect(forMachine.whenDue(later("2 hours"))).toEqual({ _tag: "GiveUp" });
  });

  test("a machine's claim keeps the sweep away until it lapses, even past the hour", () => {
    const claimedAt = later(Duration.seconds(59 * 60 + 30));
    const claimed = forMachine
      .waitingForMachine(later(maxWaitForMachine))
      .claimed(claimedAt);
    const lapsesAt = DateTime.addDuration(claimedAt, claimLease);

    expect(claimed.isDue(later(maxWaitForMachine))).toBe(false);
    expect(claimed.isDue(lapsesAt)).toBe(true);
    expect(claimed.whenDue(lapsesAt)).toEqual({ _tag: "GiveUp" });
  });
});
