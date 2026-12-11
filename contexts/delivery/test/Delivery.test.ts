/** The rules of a delivery's life that need no database to check. */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Schema } from "effect";
import {
  Attempt,
  Responded,
  TimedOut,
  Unreachable,
} from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import {
  claimLease,
  Delivery,
  machineDidNotTake,
  maxRequeueDelay,
  maxWaitForMachine,
  noMachineListening,
  notSent,
  requeueAfter,
  sentNothing,
} from "../src/domain/Delivery.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { RequestId } from "../src/domain/RequestId.ts";
import { defaultWaits } from "../src/domain/RetrySchedule.ts";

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

const attemptWith = (outcome: Attempt["outcome"], number = 1) =>
  new Attempt({
    id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    deliveryId: delivery.id,
    number,
    url: delivery.url,
    startedAt: createdAt,
    durationMillis: 12,
    outcome,
  });

/** The default schedule, with no jitter drawn. */
const schedule = { waits: defaultWaits, draw: 0 };
/** A schedule with nothing left in it. */
const noRetries = { waits: [], draw: 0 };

const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

describe("Delivery", () => {
  test("a new delivery is pending, unclaimed, ready at once, and due a check soon", () => {
    expect(delivery.status).toBe("pending");
    expect(delivery.readyAt).toEqual(createdAt);
    expect(delivery.retries).toBe(0);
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

  test("a successful attempt settles the delivery, and a failed one with no retry left fails it", () => {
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
      schedule,
    );
    const failed = claimed.afterAttempt(
      attemptWith(new Unreachable({ reason: "connection refused" })),
      later("1 second"),
      noRetries,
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

  test("only the sweep's giving up is an attempt that sent nothing", () => {
    const givenUp = (reason: string, durationMillis = 0) =>
      new Attempt({
        ...attemptWith(new Unreachable({ reason })),
        durationMillis,
      });

    expect(sentNothing(forMachine, givenUp(noMachineListening))).toBe(true);
    expect(sentNothing(forMachine, givenUp(machineDidNotTake))).toBe(true);
    // A machine that could not reach its own destination did send.
    expect(sentNothing(forMachine, givenUp("connection refused"))).toBe(false);
    expect(sentNothing(forMachine, givenUp(noMachineListening, 3))).toBe(false);
    // The dispatcher's attempts went out, but for one it refused to make.
    expect(sentNothing(delivery, givenUp(noMachineListening))).toBe(false);
    expect(sentNothing(delivery, givenUp(notSent("Not public.")))).toBe(true);
    expect(sentNothing(delivery, givenUp(notSent("Not public."), 3))).toBe(
      false,
    );
    expect(sentNothing(forMachine, givenUp(notSent("Not public.")))).toBe(
      false,
    );
    expect(notSent("Not public.")).toBe(
      "Not sent: Not public. Change the destination's url and apply routing: the next retry goes where routing points then, and a delivery that has failed goes there when it is replayed.",
    );
    expect(
      sentNothing(
        forMachine,
        new Attempt({
          ...attemptWith(new TimedOut({ afterMillis: 0 })),
          durationMillis: 0,
        }),
      ),
    ).toBe(false);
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

  test("a machine's delivery resumed after a pause has its hour again, and is due a check as a new one is", () => {
    const resumedAt = later(Duration.hours(3));
    const resumed = forMachine.resumed(resumedAt);

    expect(forMachine.isTakeable(resumedAt)).toBe(false);
    expect(resumed.readyAt).toEqual(resumedAt);
    expect(resumed.dueAt).toEqual(
      DateTime.addDuration(resumedAt, requeueAfter),
    );
    expect(resumed.waitEndsAt).toEqual(
      DateTime.addDuration(resumedAt, maxWaitForMachine),
    );
    expect(resumed.isTakeable(resumedAt)).toBe(true);
    expect(resumed.isDue(resumedAt)).toBe(false);
    expect(resumed.whenDue(resumedAt, false)).toEqual({
      _tag: "WaitForMachine",
      until: resumed.waitEndsAt,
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
      schedule,
    );
    expect(settled.isTakeable(later("2 seconds"))).toBe(false);
    // A replay gives it another hour, from the replay.
    const replay = settled.replay(later("1 day"));
    if (replay._tag !== "Reopened") throw new Error(replay._tag);
    expect(replay.delivery.isTakeable(later("1 day"))).toBe(true);
    expect(
      replay.delivery.isTakeable(
        DateTime.addDuration(later("1 day"), maxWaitForMachine),
      ),
    ).toBe(false);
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
      schedule,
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
    expect(
      refusal(delivery, { readyAt: DateTime.formatIso(later("1 hour")) }),
    ).toContain("a pending delivery is not due before it is ready");
    expect(refusal(delivery, { retries: 1 })).toContain(
      "a delivery has had an attempt before each retry",
    );
    expect(refusal(settled, { attemptCount: 0 })).toContain(
      "a delivered or failed delivery has had an attempt",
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
    expect(() => new Delivery({ ...delivery, retries: -1 })).toThrow();
  });

  test("every state retries and replays leave a delivery in is one it can be in", () => {
    const retrying = delivery
      .claimed(createdAt)
      .afterAttempt(attemptWith(serverError), later("1 second"), schedule);
    const failed = retrying
      .claimed(retrying.readyAt)
      .afterAttempt(attemptWith(serverError, 2), retrying.readyAt, noRetries);
    const replay = failed.replay(later("1 day"));
    if (replay._tag !== "Reopened") throw new Error(replay._tag);
    const reopened = replay.delivery;
    const retriedAgain = reopened
      .claimed(later("1 day"))
      .afterAttempt(attemptWith(serverError, 3), later("1 day"), schedule);

    for (const state of [
      retrying,
      retrying.requeued(retrying.readyAt),
      retrying.claimed(retrying.readyAt),
      failed,
      reopened,
      reopened.claimed(later("1 day")),
      retriedAgain,
    ]) {
      expect(
        Schema.decodeUnknownSync(DeliveryJson)(
          Schema.encodeSync(DeliveryJson)(state),
        ),
      ).toEqual(state);
    }
    // A pending delivery with attempts behind it is a retry or a replay.
    expect(retrying.isPending && retrying.attemptCount === 1).toBe(true);
    expect(reopened.isPending && reopened.attemptCount === 2).toBe(true);
  });

  test("a failed attempt the dispatcher made leaves it pending, ready at the end of the wait", () => {
    const at = later("1 second");
    for (const outcome of [
      serverError,
      new Unreachable({ reason: "connection refused" }),
      new TimedOut({ afterMillis: 30_000 }),
    ]) {
      const retried = delivery
        .claimed(createdAt)
        .afterAttempt(attemptWith(outcome), at, schedule);
      const readyAt = DateTime.addDuration(at, Duration.seconds(30));

      expect(retried.status).toBe("pending");
      expect(retried.completedAt).toBeNull();
      expect(retried.attemptCount).toBe(1);
      expect(retried.lastOutcome).toBe(outcome._tag);
      expect(retried.lastDurationMillis).toBe(12);
      expect(retried.responseStatus).toBe(
        outcome._tag === "Responded" ? 503 : null,
      );
      expect(retried.retries).toBe(1);
      expect(retried.readyAt).toEqual(readyAt);
      expect(retried.dueAt).toEqual(readyAt);
      expect(retried.claimedUntil).toBeNull();
      expect(retried.nextAttemptAt).toEqual(readyAt);
    }
  });

  test("a delivery waiting for a retry cannot be claimed before it is ready, though a message for it arrives", () => {
    const at = later("1 second");
    const retried = delivery
      .claimed(createdAt)
      .afterAttempt(attemptWith(serverError), at, schedule);
    const readyAt = DateTime.addDuration(at, Duration.seconds(30));

    expect(retried.isClaimable(at)).toBe(false);
    expect(
      retried.isClaimable(DateTime.subtractDuration(readyAt, "1 milli")),
    ).toBe(false);
    expect(retried.isDue(DateTime.subtractDuration(readyAt, "1 milli"))).toBe(
      false,
    );
    expect(retried.isClaimable(readyAt)).toBe(true);
    expect(retried.isDue(readyAt)).toBe(true);
  });

  test("each retry takes the next wait of the schedule, and the last failure fails it", () => {
    let current = delivery;
    let at = createdAt;
    const waits: Array<number> = [];
    for (let number = 1; current.isPending; number++) {
      current = current
        .claimed(at)
        .afterAttempt(attemptWith(serverError, number), at, schedule);
      if (current.isPending) {
        waits.push(Duration.toSeconds(DateTime.distance(at, current.readyAt)));
        at = current.readyAt;
      }
    }

    expect(waits).toEqual([
      30, 120, 600, 1800, 3600, 7200, 14_400, 28_800, 28_800,
    ]);
    expect(current.status).toBe("failed");
    expect(current.attemptCount).toBe(10);
    expect(current.retries).toBe(9);
    expect(current.dueAt).toBeNull();
    expect(current.completedAt).toEqual(at);
    expect(current.nextAttemptAt).toBeNull();
  });

  test("a retry's wait is lengthened by the jitter drawn, never shortened", () => {
    const at = later("1 second");
    const waitFor = (draw: number) =>
      DateTime.distance(
        at,
        delivery.claimed(createdAt).afterAttempt(attemptWith(serverError), at, {
          waits: defaultWaits,
          draw,
        }).readyAt,
      );

    expect(waitFor(0)).toEqual(Duration.seconds(30));
    expect(waitFor(0.5)).toEqual(Duration.millis(31_500));
    expect(Duration.toMillis(waitFor(0.999_999))).toBeLessThan(33_000);
  });

  test("a machine's delivery is never retried: one failed attempt fails it", () => {
    const failed = forMachine
      .claimed(createdAt)
      .afterAttempt(attemptWith(serverError), later("1 second"), schedule);

    expect(failed.status).toBe("failed");
    expect(failed.retries).toBe(0);
    expect(failed.dueAt).toBeNull();
  });

  test("a retry whose message is lost is queued again 30 seconds after it was ready, doubling from there, however old the delivery", () => {
    const at = later("3 hours");
    const retried = delivery
      .claimed(at)
      .afterAttempt(attemptWith(serverError), at, schedule);
    const readyAt = retried.readyAt;

    const once = retried.requeued(readyAt);
    const twice = once.requeued(DateTime.addDuration(readyAt, "30 seconds"));

    expect(once.dueAt).toEqual(DateTime.addDuration(readyAt, "30 seconds"));
    expect(twice.dueAt).toEqual(DateTime.addDuration(readyAt, "60 seconds"));
  });

  test("a machine's wait counts from when it was ready", () => {
    const ready = new Delivery({
      ...forMachine,
      readyAt: later("2 hours"),
      dueAt: later("7230 seconds"),
    });

    expect(ready.whenDue(later("150 minutes"), false)).toEqual({
      _tag: "WaitForMachine",
      until: later("3 hours"),
    });
    expect(ready.whenDue(later("3 hours"), false)).toEqual({
      _tag: "GiveUp",
      reason: noMachineListening,
    });
  });

  test("a replay reopens a settled delivery: pending, ready now, at the start of its schedule, its last outcome kept", () => {
    const now = later("1 day");
    const ok = new Responded({
      status: 200,
      contentType: null,
      bodyExcerpt: new Uint8Array(),
    });
    for (const settled of [
      delivery.afterAttempt(attemptWith(serverError), createdAt, noRetries),
      delivery.afterAttempt(attemptWith(ok), createdAt, schedule),
    ]) {
      const replay = settled.replay(now);
      if (replay._tag !== "Reopened") throw new Error(replay._tag);
      const reopened = replay.delivery;

      expect(reopened.status).toBe("pending");
      expect(reopened.completedAt).toBeNull();
      expect(reopened.readyAt).toEqual(now);
      expect(reopened.retries).toBe(0);
      expect(reopened.dueAt).toEqual(DateTime.addDuration(now, requeueAfter));
      expect(reopened.claimedUntil).toBeNull();
      expect(reopened.attemptCount).toBe(settled.attemptCount);
      expect(reopened.lastOutcome).toBe(settled.lastOutcome);
      expect(reopened.responseStatus).toBe(settled.responseStatus);
      expect(reopened.id).toBe(settled.id);
      expect(reopened.isClaimable(now)).toBe(true);
    }
  });

  test("a replay brings a delivery waiting for a retry forward, and restarts its schedule", () => {
    const waiting = delivery
      .afterAttempt(attemptWith(serverError), createdAt, schedule)
      .afterAttempt(attemptWith(serverError, 2), later("1 minute"), schedule);
    const now = later("2 minutes");
    expect(waiting.isClaimable(now)).toBe(false);

    const replay = waiting.replay(now);
    if (replay._tag !== "Reopened") throw new Error(replay._tag);

    expect(waiting.retries).toBe(2);
    expect(replay.delivery.retries).toBe(0);
    expect(replay.delivery.readyAt).toEqual(now);
    expect(replay.delivery.isClaimable(now)).toBe(true);
  });

  test("a replay leaves alone a delivery being sent, and one already owed", () => {
    const now = later("10 seconds");

    expect(delivery.claimed(createdAt).replay(now)).toEqual({
      _tag: "Sending",
    });
    expect(delivery.replay(now)).toEqual({ _tag: "Owed" });
    // A claim that lapsed holds nothing: owed, as if never claimed.
    expect(delivery.claimed(createdAt).replay(later(claimLease))).toEqual({
      _tag: "Owed",
    });
  });

  test("a replayed machine's delivery waits an hour from its replay", () => {
    const failed = forMachine.afterAttempt(
      attemptWith(new Unreachable({ reason: noMachineListening })),
      later(maxWaitForMachine),
      schedule,
    );
    const now = later("1 day");
    const replay = failed.replay(now);
    if (replay._tag !== "Reopened") throw new Error(replay._tag);

    expect(failed.status).toBe("failed");
    expect(replay.delivery.whenDue(later("1 day"), false)).toEqual({
      _tag: "WaitForMachine",
      until: DateTime.addDuration(now, maxWaitForMachine),
    });
  });

  test("cancelled, a pending delivery is settled with nothing scheduled, never claimed, taken or due", () => {
    const now = later("10 seconds");
    const cancel = delivery.cancel(now);
    if (cancel._tag !== "Cancelled") throw new Error(cancel._tag);
    const cancelled = cancel.delivery;

    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.completedAt).toEqual(now);
    expect(cancelled.dueAt).toBeNull();
    expect(cancelled.attemptCount).toBe(0);
    expect(cancelled.isClaimable(later("1 day"))).toBe(false);
    expect(cancelled.isDue(later("1 day"))).toBe(false);
    expect(cancelled.nextAttemptAt).toBeNull();
    const forMachineCancel = forMachine.cancel(now);
    if (forMachineCancel._tag !== "Cancelled") {
      throw new Error(forMachineCancel._tag);
    }
    expect(forMachineCancel.delivery.isTakeable(now)).toBe(false);
    // It is a delivery that can be: stored and read back as it is.
    expect(
      Schema.decodeUnknownSync(DeliveryJson)(
        Schema.encodeSync(DeliveryJson)(cancelled),
      ),
    ).toEqual(cancelled);
  });

  test("a delivery waiting for a retry is cancelled, its attempts kept", () => {
    const waiting = delivery.afterAttempt(
      attemptWith(serverError),
      createdAt,
      schedule,
    );
    const cancel = waiting.cancel(later("5 seconds"));
    if (cancel._tag !== "Cancelled") throw new Error(cancel._tag);

    expect(cancel.delivery.attemptCount).toBe(1);
    expect(cancel.delivery.responseStatus).toBe(503);
    expect(cancel.delivery.readyAt).toEqual(waiting.readyAt);
  });

  test("a cancel leaves alone a delivery being sent, and one settled", () => {
    const now = later("10 seconds");

    expect(delivery.claimed(createdAt).cancel(now)).toEqual({
      _tag: "Sending",
    });
    const settled = delivery.afterAttempt(
      attemptWith(
        new Responded({
          status: 200,
          contentType: null,
          bodyExcerpt: new Uint8Array(),
        }),
      ),
      createdAt,
      schedule,
    );
    expect(settled.cancel(now)).toEqual({ _tag: "Settled" });
    const cancelled = delivery.cancelled(now);
    expect(cancelled.cancel(later("1 minute"))).toEqual({ _tag: "Settled" });
  });

  // The hand-out model's `LateAttemptIgnored`: a claim that lapsed while
  // its sender still sent holds nothing, so the delivery is cancelled, and
  // the claim goes with it, so its sender's late report is not heard.
  test("a cancel takes a lapsed claim with it", () => {
    const lapsed = delivery.claimed(createdAt);
    const cancel = lapsed.cancel(later(claimLease));
    if (cancel._tag !== "Cancelled") throw new Error(cancel._tag);

    expect(cancel.delivery.claimedUntil).toBeNull();
  });

  test("a cancelled delivery is replayed as a settled one is", () => {
    const cancelled = delivery.cancelled(later("10 seconds"));
    const now = later("1 hour");
    const replay = cancelled.replay(now);
    if (replay._tag !== "Reopened") throw new Error(replay._tag);

    expect(replay.delivery.status).toBe("pending");
    expect(replay.delivery.readyAt).toEqual(now);
    expect(replay.delivery.completedAt).toBeNull();
    expect(replay.delivery.isClaimable(now)).toBe(true);
  });

  test("retargeted, a delivery goes to the new URL with the new timeout, and is sent by whoever sent it", () => {
    const moved = forMachine.retargeted({
      url: "http://localhost:4000/hooks",
      timeoutSeconds: 5,
    });

    expect(moved.url).toBe("http://localhost:4000/hooks");
    expect(moved.timeoutSeconds).toBe(5);
    expect(moved.via).toBe("listen");
    expect(moved.destination).toBe(forMachine.destination);
  });
});
