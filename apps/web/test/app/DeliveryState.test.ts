/**
 * Where a delivery stands as a person reads it, and what is said about
 * its attempts: pure functions of a delivery, its attempts and the time.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as DeliveryState from "../../src/app/domain/DeliveryState.ts";
import { answered, attempt, delivery, now } from "./fixtures.ts";

const at = (text: string) => DateTime.makeUnsafe(text);

describe("DeliveryState.of", () => {
  test("a settled delivery is as its status says, with its attempts", () => {
    expect(DeliveryState.of(delivery(1, { attemptCount: 3 }), now)).toEqual({
      _tag: "Failed",
      attempts: 3,
    });
    expect(DeliveryState.of(delivery(1, { status: "delivered" }), now)).toEqual(
      { _tag: "Delivered", attempts: 1 },
    );
  });

  test("a cancelled one is cancelled, with the attempts it had, and says so in a word", () => {
    const state = DeliveryState.of(
      delivery(1, { status: "cancelled", attemptCount: 2 }),
      now,
    );
    expect(state).toEqual({ _tag: "Cancelled", attempts: 2 });
    expect(DeliveryState.label(state)).toBe("Cancelled");
    expect(DeliveryState.headline(state)).toBe("Cancelled");
  });

  test("a pending one attempted, with its next attempt ahead, is retrying", () => {
    const next = at("2026-11-27T12:04:00Z");
    expect(
      DeliveryState.of(
        delivery(1, { status: "pending", attemptCount: 2, readyAt: next }),
        now,
      ),
    ).toEqual({ _tag: "Retrying", attempts: 2, nextAttemptAt: next });
  });

  test("a pending one owed an attempt now is pending: never tried, replayed, or due", () => {
    expect(
      DeliveryState.of(
        delivery(1, { status: "pending", attemptCount: 0, readyAt: now }),
        now,
      ),
    ).toEqual({ _tag: "Pending", attempts: 0 });
    // Replayed: ready now, with attempts behind it.
    expect(
      DeliveryState.of(
        delivery(1, { status: "pending", attemptCount: 3, readyAt: now }),
        now,
      )._tag,
    ).toBe("Pending");
    // Its wait is over: it is about to be sent.
    expect(
      DeliveryState.of(
        delivery(1, {
          status: "pending",
          attemptCount: 1,
          readyAt: at("2026-11-27T11:59:00Z"),
        }),
        now,
      )._tag,
    ).toBe("Pending");
  });
});

describe("DeliveryState.headline", () => {
  test("says how many attempts a settled delivery took, when it took more than one", () => {
    expect(DeliveryState.headline({ _tag: "Delivered", attempts: 1 })).toBe(
      "Delivered",
    );
    expect(DeliveryState.headline({ _tag: "Delivered", attempts: 2 })).toBe(
      "Delivered on attempt 2",
    );
    expect(DeliveryState.headline({ _tag: "Failed", attempts: 1 })).toBe(
      "Failed",
    );
    expect(DeliveryState.headline({ _tag: "Failed", attempts: 10 })).toBe(
      "Failed after 10 attempts",
    );
    expect(
      DeliveryState.headline({
        _tag: "Retrying",
        attempts: 1,
        nextAttemptAt: now,
      }),
    ).toBe("Retrying");
    expect(DeliveryState.headline({ _tag: "Pending", attempts: 0 })).toBe(
      "Pending",
    );
  });

  test("the next attempt is said from now", () => {
    expect(DeliveryState.nextAttempt(now, at("2026-11-27T12:04:00Z"))).toBe(
      "next attempt in 4 min",
    );
    expect(DeliveryState.nextAttempt(now, at("2026-11-27T12:00:30Z"))).toBe(
      "next attempt in 30 s",
    );
  });
});

describe("DeliveryState.followedBy", () => {
  const first = attempt(1, 1, {
    startedAt: at("2026-11-27T11:54:00Z"),
    durationMillis: 2000,
  });
  const second = attempt(1, 2, { startedAt: at("2026-11-27T11:54:32Z") });

  test("says how long after an attempt ended the next began", () => {
    expect(DeliveryState.followedBy(delivery(1), first, second)).toBe(
      "tried again after 30 s",
    );
  });

  test("after a success, or for a machine's delivery, only a replay could follow", () => {
    expect(
      DeliveryState.followedBy(
        delivery(1),
        attempt(1, 1, {
          startedAt: at("2026-11-25T11:54:00Z"),
          outcome: answered(200),
        }),
        second,
      ),
    ).toBe("replayed after 2 d");
    expect(
      DeliveryState.followedBy(delivery(1, { via: "listen" }), first, second),
    ).toBe("replayed after 30 s");
  });
});

describe("DeliveryState.elsewhere", () => {
  test("names an attempt's URL only when the delivery goes somewhere else now", () => {
    const now = delivery(1);
    expect(DeliveryState.elsewhere(now, attempt(1, 1))).toBeNull();
    expect(
      DeliveryState.elsewhere(now, attempt(1, 1, { url: null })),
    ).toBeNull();
    expect(
      DeliveryState.elsewhere(
        now,
        attempt(1, 1, { url: "https://old.acme.test/hooks" }),
      ),
    ).toBe("https://old.acme.test/hooks");
  });
});
