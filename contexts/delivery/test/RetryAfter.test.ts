/**
 * A destination's `Retry-After`: how its value is read, which answers it
 * is honoured on, and how it lengthens a retry's wait, and the delivery
 * and its event after an attempt that carried one.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Option } from "effect";
import {
  Attempt,
  keptHeaders,
  Responded,
  TimedOut,
} from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import { Delivery } from "../src/domain/Delivery.ts";
import { AttemptRecorded } from "../src/domain/DeliveryEvent.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { RequestId } from "../src/domain/RequestId.ts";
import * as RetryAfter from "../src/domain/RetryAfter.ts";
import { defaultWaits } from "../src/domain/RetrySchedule.ts";

const at = DateTime.makeUnsafe("2026-12-10T12:00:00Z");

const answered = (status: number, retryAfter?: string) =>
  new Responded({
    status,
    contentType: null,
    bodyExcerpt: new Uint8Array(),
    headers: keptHeaders(
      retryAfter === undefined ? [] : [["Retry-After", retryAfter]],
    ),
  });

const seconds = (option: Option.Option<Duration.Duration>) =>
  Option.map(option, Duration.toSeconds);

describe("RetryAfter.read", () => {
  test("reads whole seconds", () => {
    expect(seconds(RetryAfter.read("120", at))).toEqual(Option.some(120));
    expect(seconds(RetryAfter.read(" 0 ", at))).toEqual(Option.some(0));
  });

  test("reads an HTTP date, from when the answer was recorded", () => {
    expect(
      seconds(RetryAfter.read("Thu, 10 Dec 2026 13:00:00 GMT", at)),
    ).toEqual(Option.some(3600));
  });

  test("a date already past asks for no wait", () => {
    expect(
      seconds(RetryAfter.read("Thu, 10 Dec 2026 11:00:00 GMT", at)),
    ).toEqual(Option.some(0));
  });

  test("anything else cannot be read", () => {
    for (const value of [
      "",
      "soon",
      "-5",
      "1.5",
      "2026-12-10T13:00:00Z",
      "Thu, not a date",
    ]) {
      expect(RetryAfter.read(value, at)).toEqual(Option.none());
    }
  });

  test("a date the calendar does not have cannot be read", () => {
    // A date parser moves 31 February on to March, which would be a wait
    // nobody asked for.
    for (const value of [
      "Wed, 31 Feb 2027 13:00:00 GMT",
      "Thu, 31 Dec 2026 24:00:00 GMT",
      "Fri, 10 Dec 2026 13:00:00 GMT",
    ]) {
      expect(RetryAfter.read(value, at)).toEqual(Option.none());
    }
  });
});

describe("RetryAfter.asked", () => {
  test("is honoured on any answer but a 2xx", () => {
    expect(seconds(RetryAfter.asked(answered(503, "60"), at))).toEqual(
      Option.some(60),
    );
    expect(seconds(RetryAfter.asked(answered(429, "60"), at))).toEqual(
      Option.some(60),
    );
    expect(seconds(RetryAfter.asked(answered(301, "60"), at))).toEqual(
      Option.some(60),
    );
    expect(RetryAfter.asked(answered(200, "60"), at)).toEqual(Option.none());
  });

  test("never past 24 hours", () => {
    expect(seconds(RetryAfter.asked(answered(503, "999999"), at))).toEqual(
      Option.some(24 * 3600),
    );
  });

  test("nothing without an answer, a header, or one that can be read", () => {
    expect(RetryAfter.asked(new TimedOut({ afterMillis: 30_000 }), at)).toEqual(
      Option.none(),
    );
    expect(RetryAfter.asked(answered(503), at)).toEqual(Option.none());
    expect(RetryAfter.asked(answered(503, "later"), at)).toEqual(Option.none());
    const noHeaders = new Responded({
      status: 503,
      contentType: null,
      bodyExcerpt: new Uint8Array(),
    });
    expect(RetryAfter.asked(noHeaders, at)).toEqual(Option.none());
  });

  test("nothing from a value the kept headers cut short", () => {
    // The headers kept ran out of room inside its value: `86400garbage`
    // is kept as `86400`, which the whole header never said.
    const cut = new Responded({
      status: 503,
      contentType: null,
      bodyExcerpt: new Uint8Array(),
      headers: keptHeaders([
        ["x-padding", "x".repeat(8167)],
        ["Retry-After", "86400garbage"],
      ]),
    });
    expect(cut.headers?.headers.at(-1)).toEqual({
      name: "retry-after",
      value: "86400",
    });
    expect(RetryAfter.asked(cut, at)).toEqual(Option.none());
  });

  test("one kept whole is read, though headers after it were left out", () => {
    const more = new Responded({
      status: 503,
      contentType: null,
      bodyExcerpt: new Uint8Array(),
      headers: keptHeaders([
        ["Retry-After", "60"],
        ["x-padding", "x".repeat(9000)],
      ]),
    });
    expect(more.headers?.cut).toBe(true);
    expect(seconds(RetryAfter.asked(more, at))).toEqual(Option.some(60));
  });
});

describe("RetryAfter.lengthened", () => {
  test("only lengthens the schedule's wait, never shortens it", () => {
    const scheduled = Duration.seconds(30);
    expect(
      RetryAfter.lengthened(scheduled, Option.some(Duration.minutes(5))),
    ).toEqual({ wait: Duration.minutes(5), byRetryAfter: true });
    expect(
      RetryAfter.lengthened(scheduled, Option.some(Duration.seconds(5))),
    ).toEqual({ wait: scheduled, byRetryAfter: false });
    expect(RetryAfter.lengthened(scheduled, Option.none())).toEqual({
      wait: scheduled,
      byRetryAfter: false,
    });
  });
});

describe("a failed attempt with Retry-After", () => {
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
    at,
  }).claimed(at);
  const attemptWith = (outcome: Attempt["outcome"]) =>
    new Attempt({
      id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      deliveryId: delivery.id,
      number: 1,
      url: delivery.url,
      startedAt: at,
      durationMillis: 12,
      outcome,
    });
  const schedule = { waits: defaultWaits, draw: 0 };

  test("waits as long as it asked when that is longer, and the event says so", () => {
    const attempt = attemptWith(answered(503, "300"));
    const after = delivery.afterAttempt(attempt, at, schedule);

    expect(after.status).toBe("pending");
    expect(after.retries).toBe(1);
    expect(after.readyAt).toEqual(DateTime.addDuration(at, "5 minutes"));
    expect(after.dueAt).toEqual(after.readyAt);
    expect(AttemptRecorded.of(after, attempt, at).retryAfter).toBe(true);
  });

  test("waits the schedule's wait when it asked for less, and the event says nothing", () => {
    const attempt = attemptWith(answered(503, "5"));
    const after = delivery.afterAttempt(attempt, at, schedule);

    expect(after.readyAt).toEqual(DateTime.addDuration(at, "30 seconds"));
    expect(AttemptRecorded.of(after, attempt, at).retryAfter).toBeUndefined();
  });

  test("an HTTP date is read against when the attempt is recorded", () => {
    const attempt = attemptWith(answered(429, "Thu, 10 Dec 2026 14:00:00 GMT"));
    const after = delivery.afterAttempt(attempt, at, schedule);

    expect(after.readyAt).toEqual(DateTime.addDuration(at, "2 hours"));
  });

  test("still fails with no retries left, whatever it asked", () => {
    const attempt = attemptWith(answered(503, "300"));
    const after = delivery.afterAttempt(attempt, at, { waits: [], draw: 0 });

    expect(after.status).toBe("failed");
    expect(AttemptRecorded.of(after, attempt, at).retryAfter).toBeUndefined();
  });

  test("a machine's delivery is never retried, whatever it asked", () => {
    const forMachine = new Delivery({ ...delivery, via: "listen" });
    const after = forMachine.afterAttempt(
      attemptWith(answered(503, "300")),
      at,
      schedule,
    );

    expect(after.status).toBe("failed");
  });
});
