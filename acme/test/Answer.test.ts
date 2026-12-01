/**
 * The receivers' answers, from each event's plan, and the deadlines the
 * plans give: a receiver answers by the plan stored with the event, never
 * by a table of its own, and records what arrived.
 */
import { describe, expect, test } from "bun:test";
import { CanaryEventId } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer, Option } from "effect";
import { Ledger } from "../src/application/Ledger.ts";
import * as Receiver from "../src/application/Receiver.ts";
import { answerFor } from "../src/domain/Answer.ts";
import { deadlineOf, mostAttempts } from "../src/domain/Plan.ts";
import { documentedSeconds } from "../src/domain/RetryWaits.ts";
import { planOf, type Scenario } from "../src/domain/Scenario.ts";
import * as Signing from "../src/domain/Signing.ts";
import * as Webhook from "../src/domain/Webhook.ts";
import { exhausted } from "../src/scenarios/Exhausted.ts";
import { outage } from "../src/scenarios/Outage.ts";
import { retry } from "../src/scenarios/Retry.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { timeout } from "../src/scenarios/Timeout.ts";
import {
  at,
  Crypto,
  NoDestinationSecrets,
  nth,
  settingsLayer,
  signingSecret,
  TestLedger,
} from "./support.ts";

const answers = (scenario: Scenario, moment = at("2026-11-30T12:00:00Z")) =>
  [1, 2, 3, 4].map((attempt) => {
    const answer = answerFor(
      nth(scenario.receivers, 0).answers,
      attempt,
      moment,
    );
    return answer.delaySeconds > 0
      ? `${answer.status} after ${answer.delaySeconds} s`
      : `${answer.status}`;
  });

describe("what each receiver answers", () => {
  test("retry: 500 twice, then 200", () => {
    expect(answers(retry)).toEqual(["500", "500", "200", "200"]);
  });

  test("timeout: 200 only after 5 s on the first attempt, at once after", () => {
    expect(answers(timeout)).toEqual(["200 after 5 s", "200", "200", "200"]);
  });

  test("exhausted: never a success", () => {
    expect(answers(exhausted)).toEqual(["500", "500", "500", "500"]);
  });

  test("outage: 503 from 03:00 to 03:20 UTC, whatever the attempt, 200 otherwise", () => {
    expect(answers(outage, at("2026-11-30T02:59:59Z"))).toEqual([
      "200",
      "200",
      "200",
      "200",
    ]);
    expect(answers(outage, at("2026-11-30T03:00:00Z"))).toEqual([
      "503",
      "503",
      "503",
      "503",
    ]);
    expect(answers(outage, at("2026-11-30T03:19:59Z"))[0]).toBe("503");
    expect(answers(outage, at("2026-11-30T03:20:00Z"))[0]).toBe("200");
  });
});

describe("how long each event is given", () => {
  const plan = (scenario: Scenario, waits: ReadonlyArray<number>) =>
    planOf(scenario, { body: "json", bodyHash: "", waits, readApi: true });
  const hours = (scenario: Scenario, waits: ReadonlyArray<number>) => {
    const sentAt = at("2026-11-30T12:00:00Z");
    return (
      (DateTime.toEpochMillis(deadlineOf(plan(scenario, waits), sentAt)) -
        DateTime.toEpochMillis(sentAt)) /
      3_600_000
    );
  };

  test("attempts up to the first sure success, never past the schedule", () => {
    const one = nth(plan(retry, documentedSeconds).destinations, 0);
    expect(mostAttempts(plan(retry, documentedSeconds), one)).toBe(3);
    expect(mostAttempts(plan(retry, [1]), one)).toBe(2);
    expect(
      mostAttempts(
        plan(timeout, documentedSeconds),
        nth(plan(timeout, documentedSeconds).destinations, 0),
      ),
    ).toBe(2);
    expect(
      mostAttempts(
        plan(exhausted, documentedSeconds),
        nth(plan(exhausted, documentedSeconds).destinations, 0),
      ),
    ).toBe(10);
  });

  test("exhausted: the schedule's length and its jitter, about a day", () => {
    expect(hours(exhausted, documentedSeconds)).toBeGreaterThan(26);
    expect(hours(exhausted, documentedSeconds)).toBeLessThan(28);
  });

  test("steady: minutes", () => {
    expect(hours(steady, documentedSeconds) * 60).toBeLessThan(20);
  });
});

const world = Layer.mergeAll(
  TestLedger,
  settingsLayer(),
  Crypto,
  NoDestinationSecrets,
);

it.effect(
  "a receiver records an attempt for an event it knows, and answers by its plan",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const sentAt = yield* DateTime.now;
      const id = CanaryEventId.make("19700101T0000Z-retry-00");
      const webhook = yield* Webhook.build({
        kind: "json",
        provider: "stripe",
        eventId: id,
        scenario: "retry",
        sentAt,
        secret: signingSecret,
      });
      const plan = planOf(retry, {
        body: "json",
        bodyHash: yield* Webhook.hashOf(webhook.body),
        waits: [1, 1],
        readApi: true,
      });
      yield* ledger.insert([
        {
          id,
          scenario: "retry",
          sentAt,
          deadline: deadlineOf(plan, sentAt),
          plan,
        },
      ]);
      const headers = {
        ...webhook.headers,
        "x-durablehooks-delivery-id": "dlv_1",
        "x-durablehooks-request-id": "req_1",
        "x-durablehooks-attempt": "2",
      };
      const answer = yield* Receiver.receive({
        receiver: "retry",
        headers,
        body: webhook.body,
      });
      expect(answer.status).toBe(500);
      const again = yield* Receiver.receive({
        receiver: "retry",
        headers,
        body: webhook.body,
      });
      expect(again.status).toBe(500);
      const third = yield* Receiver.receive({
        receiver: "retry",
        headers: { ...headers, "x-durablehooks-attempt": "3" },
        body: webhook.body,
      });
      expect(third.status).toBe(200);
      const stranger = yield* Receiver.receive({
        receiver: "steady",
        headers,
        body: webhook.body,
      });
      expect(stranger.status).toBe(404);

      const kept = (yield* ledger.arrivals([id])).get(id) ?? [];
      expect(
        kept.map((one) => [
          one.receiver,
          one.attempt,
          one.answeredStatus,
          one.repeats,
          one.signatureOk,
          one.bodyHash === plan.bodyHash,
          one.hopArrived,
        ]),
      ).toEqual([
        ["retry", 2, 500, 1, true, true, true],
        ["retry", 3, 200, 0, true, true, true],
        ["steady", 2, 404, 0, true, true, true],
      ]);
      expect(Option.isSome(yield* ledger.find(id))).toBe(true);
    }).pipe(Effect.provide(world)),
);

it.effect("a receiver keeps nothing for an event named without its token", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const sentAt = yield* DateTime.now;
    const id = CanaryEventId.make("19700101T0000Z-retry-01");
    const webhook = yield* Webhook.build({
      kind: "json",
      provider: "stripe",
      eventId: id,
      scenario: "retry",
      sentAt,
      secret: signingSecret,
    });
    const plan = planOf(retry, {
      body: "json",
      bodyHash: yield* Webhook.hashOf(webhook.body),
      waits: [1, 1],
      readApi: true,
    });
    yield* ledger.insert([
      {
        id,
        scenario: "retry",
        sentAt,
        deadline: deadlineOf(plan, sentAt),
        plan,
      },
    ]);
    const { "x-acme-token": token, ...unsigned } = webhook.headers;
    // The event is real and its name can be guessed: without the token,
    // with another event's, or with one that is not hex, it is a stranger.
    const other = yield* Webhook.build({
      kind: "json",
      provider: "stripe",
      eventId: "19700101T0000Z-retry-02",
      scenario: "retry",
      sentAt,
      secret: signingSecret,
    });
    for (const forged of [
      undefined,
      other.headers["x-acme-token"],
      "not-hex",
      "",
    ]) {
      const headers: Record<string, string> = { ...unsigned };
      if (forged !== undefined) {
        headers["x-acme-token"] = forged;
      }
      expect(Option.isNone(yield* Receiver.claims(headers))).toBe(true);
      const answer = yield* Receiver.receive({
        receiver: "retry",
        headers,
        body: webhook.body,
      });
      expect(answer.status).toBe(404);
    }
    expect((yield* ledger.arrivals([id])).size).toBe(0);
    // With it, the same request is taken.
    expect(token).toBeDefined();
    expect(Option.getOrNull(yield* Receiver.claims(webhook.headers))).toBe(id);
  }).pipe(Effect.provide(world)),
);

it.effect("with no signing secret, no token verifies", () =>
  Effect.gen(function* () {
    const token = yield* Signing.eventToken(
      signingSecret,
      "19700101T0000Z-retry-00",
    );
    expect(
      yield* Signing.verifyEventToken("", "19700101T0000Z-retry-00", token),
    ).toBe(false);
    expect(
      yield* Signing.verifyEventToken(
        signingSecret,
        "19700101T0000Z-retry-00",
        token,
      ),
    ).toBe(true);
  }).pipe(Effect.provide(world)),
);

it.effect("a receiver keeps nothing for an event it does not know", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    // Signed as Acme signs, with the event's own token: only the ledger
    // can say it is not one Acme sent.
    const webhook = yield* Webhook.build({
      kind: "json",
      provider: "stripe",
      eventId: "19700101T0000Z-steady-00",
      scenario: "steady",
      sentAt: yield* DateTime.now,
      secret: signingSecret,
    });
    expect(Option.isSome(yield* Receiver.claims(webhook.headers))).toBe(true);
    const answer = yield* Receiver.receive({
      receiver: "steady",
      headers: {
        ...webhook.headers,
        "x-durablehooks-delivery-id": "dlv_1",
        "x-durablehooks-request-id": "req_1",
        "x-durablehooks-attempt": "1",
      },
      body: webhook.body,
    });
    expect(answer.status).toBe(404);
    const malformed = yield* Receiver.receive({
      receiver: "steady",
      headers: { "x-acme-event": "../../etc" },
      body: new Uint8Array(),
    });
    expect(malformed.status).toBe(404);
    expect(
      (yield* ledger.arrivals([CanaryEventId.make("19700101T0000Z-steady-00")]))
        .size,
    ).toBe(0);
  }).pipe(Effect.provide(world)),
);
