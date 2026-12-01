/**
 * The check, given sequences of arrivals and API answers: every scenario
 * comes out right when the service does what its documentation says, and
 * each way it can fall short is named, with how far.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import {
  answerFor,
  at as answer,
  Fixed,
  isSuccess,
} from "../src/domain/Answer.ts";
import { Arrival, ArrivedSignatures } from "../src/domain/Arrival.ts";
import { check, type CheckInput, type Sent } from "../src/domain/Check.ts";
import { deadlineOf, type Plan } from "../src/domain/Plan.ts";
import { documentedSeconds } from "../src/domain/RetryWaits.ts";
import {
  Said,
  SaidAttempt,
  SaidDelivery,
  SaidRequest,
  SaidVerification,
} from "../src/domain/Said.ts";
import { planOf, type Scenario } from "../src/domain/Scenario.ts";
import { all } from "../src/scenarios/Scenarios.ts";
import { fanOut } from "../src/scenarios/FanOut.ts";
import { forged } from "../src/scenarios/Forged.ts";
import { replay } from "../src/scenarios/Replay.ts";
import { retry } from "../src/scenarios/Retry.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { timeout } from "../src/scenarios/Timeout.ts";
import { verified } from "../src/scenarios/Verified.ts";
import { at } from "./support.ts";

const noon = at("2026-11-30T12:00:00Z");
const bodyHash = "aaaa";
const plus = (moment: DateTime.Utc, seconds: number) =>
  DateTime.addDuration(moment, Duration.millis(Math.round(seconds * 1000)));

const planFor = (
  scenario: Scenario,
  options: {
    readonly waits?: ReadonlyArray<number>;
    readonly readApi?: boolean;
  } = {},
) =>
  planOf(scenario, {
    body: "json",
    bodyHash,
    waits: options.waits ?? [30, 120],
    readApi: options.readApi ?? true,
  });

const sentOf = (
  plan: Plan,
  sentAt = noon,
  overrides: Partial<Sent> = {},
): Sent => ({
  sentAt,
  deadline: deadlineOf(plan, sentAt),
  plan,
  ingestStatus: 200,
  ingestError: null,
  ingestAnswer: "read",
  requestId: "req_1",
  deliveryIds: plan.destinations.map(
    (destination) => `dlv_${destination.receiver}`,
  ),
  replayedAt: null,
  replayClaimedAt: null,
  replayError: null,
  ...overrides,
});

const arrival = (
  receiver: string,
  attempt: number | null,
  arrivedAt: DateTime.Utc,
  answer: { readonly status: number; readonly delaySeconds?: number },
  overrides: Partial<ConstructorParameters<typeof Arrival>[0]> = {},
) =>
  new Arrival({
    receiver,
    deliveryId: `dlv_${receiver}`,
    requestId: "req_1",
    attempt,
    arrivedAt,
    bodyHash,
    signatureOk: true,
    missingHeaders: [],
    hopArrived: false,
    answeredStatus: answer.status,
    answeredDelaySeconds: answer.delaySeconds ?? 0,
    repeats: 0,
    ...overrides,
  });

/** The signatures the service puts on an attempt of a verified webhook, made at `moment`. */
const freshlySigned = (
  receiver: string,
  moment: DateTime.Utc,
  overrides: Partial<ConstructorParameters<typeof ArrivedSignatures>[0]> = {},
) =>
  new ArrivedSignatures({
    providerTimestamp: Math.floor(DateTime.toEpochMillis(moment) / 1000),
    providerMatches: true,
    webhookId: `dlv_${receiver}`,
    webhookTimestamp: Math.floor(DateTime.toEpochMillis(moment) / 1000),
    ours: "verifies",
    verified: "true",
    ...overrides,
  });

/** What the service would record of an arrival. */
const recorded = (one: Arrival, timeoutSeconds: number) =>
  one.answeredDelaySeconds >= timeoutSeconds
    ? new SaidAttempt({
        number: one.attempt ?? 0,
        outcome: "TimedOut",
        status: null,
      })
    : new SaidAttempt({
        number: one.attempt ?? 0,
        outcome: "Responded",
        status: one.answeredStatus,
      });

/**
 * The service doing exactly what its documentation says: each attempt two
 * seconds into its window, answered as the plan says, replayed a minute
 * after it is delivered, and read back once everything has arrived.
 */
const perfect = (plan: Plan, sentAt = noon) => {
  const arrivals: Array<Arrival> = [];
  const deliveries: Array<SaidDelivery> = [];
  let replayedAt: DateTime.Utc | null = null;
  let last = sentAt;
  for (const destination of plan.destinations) {
    let moment = plus(sentAt, 2);
    let number = 1;
    const mine: Array<Arrival> = [];
    for (;;) {
      const answer = answerFor(destination.answers, number, moment);
      mine.push(
        arrival(
          destination.receiver,
          number,
          moment,
          answer,
          plan.signed === "verified"
            ? { signatures: freshlySigned(destination.receiver, moment) }
            : {},
        ),
      );
      const held = Math.min(answer.delaySeconds, destination.timeoutSeconds);
      const succeeded =
        isSuccess(answer.status) &&
        answer.delaySeconds < destination.timeoutSeconds;
      if (succeeded || number > plan.waits.length) {
        last = plus(moment, held);
        break;
      }
      moment = plus(moment, held + (plan.waits[number - 1] ?? 0) + 2);
      number++;
    }
    if (plan.replay) {
      replayedAt = plus(moment, 60);
      number++;
      moment = plus(replayedAt, 2);
      mine.push(arrival(destination.receiver, number, moment, { status: 200 }));
      last = moment;
    }
    arrivals.push(...mine);
    const final = mine[mine.length - 1];
    deliveries.push(
      new SaidDelivery({
        id: `dlv_${destination.receiver}`,
        destination: destination.receiver,
        status:
          final !== undefined &&
          isSuccess(final.answeredStatus) &&
          final.answeredDelaySeconds < destination.timeoutSeconds
            ? "delivered"
            : "failed",
        attemptCount: mine.length,
        attempts: mine.map((one) => recorded(one, destination.timeoutSeconds)),
      }),
    );
  }
  const readAt = plus(last, 5);
  return {
    arrivals,
    said: new Said({ readAt: DateTime.toEpochMillis(readAt), deliveries }),
    replayedAt,
    now: plus(readAt, 1),
  };
};

/** What the API says of a forged webhook, held as it must be. */
const heldSaid = (readAt = plus(noon, 30)) =>
  new Said({
    readAt: DateTime.toEpochMillis(readAt),
    deliveries: [],
    request: new SaidRequest({
      verification: new SaidVerification({
        status: "failed",
        mode: "enforce",
        reason: "NoMatch",
      }),
    }),
  });

const run = (
  plan: Plan,
  options: Partial<Omit<CheckInput, "event">> & {
    readonly event?: Partial<Sent>;
  } = {},
) => {
  if (plan.signed === "forged") {
    // Held as it must be: answered 401, nothing arrived, held by the API.
    const event = sentOf(plan, noon, {
      ingestStatus: 401,
      ingestError: "The webhook's signature could not be verified.",
      deliveryIds: null,
      ...options.event,
    });
    return check({
      event,
      arrivals: options.arrivals ?? [],
      said: options.said === undefined ? heldSaid() : options.said,
      now: options.now ?? event.deadline,
    });
  }
  const world = perfect(plan);
  return check({
    event: sentOf(plan, noon, {
      replayedAt: world.replayedAt,
      ...options.event,
    }),
    arrivals: options.arrivals ?? world.arrivals,
    said: options.said === undefined ? world.said : options.said,
    now: options.now ?? world.now,
  });
};

const wrongSteps = (result: ReturnType<typeof check>) =>
  result.steps
    .filter((step) => step.verdict === "wrong")
    .map(
      (step) =>
        `${step.name}${step.destination === null ? "" : ` ${step.destination}`}: ${step.finding}`,
    );

describe("every scenario comes out right when the service does as documented", () => {
  for (const scenario of all) {
    for (const waits of [documentedSeconds, [1, 1]]) {
      test(`${scenario.name}, waits ${waits.length === 2 ? "1,1" : "documented"}`, () => {
        const plan = planFor(scenario, { waits });
        const result = run(plan);
        expect(wrongSteps(result)).toEqual([]);
        expect(result.verdict).toBe("right");
        expect(result.finding).toBeNull();
      });
    }
  }

  test("an outage: sent in the window, retried past it, delivered after it", () => {
    const { outage } = Object.fromEntries(all.map((one) => [one.name, one]));
    const plan = planFor(outage as Scenario, { waits: documentedSeconds });
    const sentAt = at("2026-11-30T03:05:00Z");
    const world = perfect(plan, sentAt);
    expect(world.arrivals.map((one) => one.answeredStatus)).toEqual([
      503, 503, 503, 503, 200,
    ]);
    const result = check({
      event: sentOf(plan, sentAt),
      arrivals: world.arrivals,
      said: world.said,
      now: world.now,
    });
    expect(wrongSteps(result)).toEqual([]);
    expect(result.verdict).toBe("right");
  });
});

describe("retry", () => {
  const plan = planFor(retry);
  const first = plus(noon, 2);
  const attempts = (secondsAfterFirst: ReadonlyArray<number>) =>
    secondsAfterFirst.map((offset, index) =>
      arrival("retry", index + 1, plus(first, offset), {
        status: index < 2 ? 500 : 200,
      }),
    );

  test("a retry later than its wait, its jitter and the slack says how late", () => {
    // Attempt 2 is due by 33 s (30 s and its jitter) and 45 s of slack: 78 s.
    const result = run(plan, {
      arrivals: attempts([0, 78 + 94, 78 + 94 + 125]),
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe("Attempt 2 (retry): 94 s late.");
  });

  test("a retry before its wait is over says how early", () => {
    const result = run(plan, { arrivals: attempts([0, 10, 10 + 125]) });
    expect(result.finding).toBe("Attempt 2 (retry): 20 s early.");
  });

  test("a retry still to come is open until its window closes", () => {
    const arrivals = attempts([0]);
    const result = run(plan, { arrivals, said: null, now: plus(first, 40) });
    expect(result.verdict).toBe("open");
    expect(result.wakeAt).toEqual(plus(first, 78));
    const next = result.steps.find((step) => step.name === "Attempt 2");
    expect(next?.verdict).toBe("open");
    expect(next?.expectedFrom).toEqual(plus(first, 30));
    expect(next?.expectedBy).toEqual(plus(first, 78));
  });

  test("a retry that never comes is waited for a while past its window, then wrong", () => {
    // Attempt 3 is due by 32 + 132 + 45 = 209 s after the first.
    const late = run(plan, {
      arrivals: attempts([0, 32]),
      said: null,
      now: plus(first, 300),
    });
    expect(late.verdict).toBe("open");
    expect(late.wakeAt).toEqual(plus(first, 209 + 600));
    const result = run(plan, {
      arrivals: attempts([0, 32]),
      said: null,
      now: plus(first, 812),
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe("Attempt 3 (retry): never arrived.");
  });

  test("an attempt missing at the deadline is wrong, whatever else is open", () => {
    const sent = sentOf(plan);
    const result = check({
      event: sent,
      arrivals: [],
      said: null,
      now: sent.deadline,
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe("Attempt 1 (retry): never arrived.");
  });

  test("a repeat of an attempt is counted, and still right", () => {
    const arrivals = attempts([0, 32, 32 + 122]).map((one) =>
      one.attempt === 2 ? new Arrival({ ...one, repeats: 1 }) : one,
    );
    const result = run(plan, { arrivals });
    expect(result.verdict).toBe("right");
    expect(result.repeats).toBe(1);
    expect(result.steps.find((step) => step.name === "Attempt 2")?.saw).toBe(
      "Arrived, answered 500. It arrived 2 times.",
    );
  });

  test("an attempt after the one that succeeded should not have been made", () => {
    const arrivals = [
      ...attempts([0, 32, 32 + 122]),
      arrival("retry", 4, plus(first, 400), { status: 200 }),
    ];
    const result = run(plan, { arrivals });
    expect(result.verdict).toBe("wrong");
    expect(wrongSteps(result)).toContain(
      "Attempt 4 retry: should not have been made",
    );
  });

  test("an attempt without its delivery id", () => {
    const result = run(plan, {
      arrivals: perfect(plan).arrivals.map((one) =>
        one.attempt === 2 ? new Arrival({ ...one, deliveryId: null }) : one,
      ),
    });
    expect(result.finding).toBe(
      "Intact (retry): attempt 2: x-durablehooks-delivery-id did not arrive.",
    );
  });

  test("the API listing another delivery than the one that arrived", () => {
    const world = perfect(plan);
    const said = new Said({
      readAt: world.said.readAt,
      deliveries: world.said.deliveries.map(
        (delivery) => new SaidDelivery({ ...delivery, id: "dlv_other" }),
      ),
    });
    expect(run(plan, { said }).finding).toBe(
      "Settled (retry): the service lists another delivery for retry than the one that arrived.",
    );
  });

  test("a body that changed on the way", () => {
    const arrivals = attempts([0, 32, 32 + 122]).map((one) =>
      one.attempt === 2 ? new Arrival({ ...one, bodyHash: "bbbb" }) : one,
    );
    const result = run(plan, { arrivals });
    expect(result.finding).toBe("Intact (retry): attempt 2: the body changed.");
  });

  test("a signature that no longer verifies, a header lost, the hop's kept", () => {
    const arrivals = attempts([0, 32, 32 + 122]).map((one) =>
      one.attempt === 3
        ? new Arrival({
            ...one,
            signatureOk: false,
            missingHeaders: ["x-acme-event"],
            hopArrived: true,
          })
        : one,
    );
    const result = run(plan, { arrivals });
    const intact = result.steps.find((step) => step.name === "Intact");
    expect(intact?.verdict).toBe("wrong");
    expect(intact?.saw).toBe(
      "Attempt 3: the signature no longer verifies; attempt 3: x-acme-event did not arrive; attempt 3: x-forwarded-host arrived.",
    );
  });

  test("the API disagreeing with what arrived", () => {
    const world = perfect(plan);
    const delivery = world.said.deliveries[0];
    if (delivery === undefined) throw new Error("no delivery");
    const said = new Said({
      readAt: world.said.readAt,
      deliveries: [
        new SaidDelivery({
          ...delivery,
          attempts: delivery.attempts.map((one) =>
            one.number === 2 ? new SaidAttempt({ ...one, status: 502 }) : one,
          ),
        }),
      ],
    });
    const result = run(plan, { said });
    expect(result.finding).toBe(
      "Attempt 2 (retry): the service recorded it as responded 502; it responded 500.",
    );
  });

  test("the API saying failed, or counting an attempt that never arrived", () => {
    const world = perfect(plan);
    const delivery = world.said.deliveries[0];
    if (delivery === undefined) throw new Error("no delivery");
    const failed = run(plan, {
      said: new Said({
        readAt: world.said.readAt,
        deliveries: [new SaidDelivery({ ...delivery, status: "failed" })],
      }),
    });
    expect(failed.finding).toBe("Settled (retry): the service says failed.");
    const extra = run(plan, {
      said: new Said({
        readAt: world.said.readAt,
        deliveries: [
          new SaidDelivery({
            ...delivery,
            attemptCount: 4,
            attempts: [
              ...delivery.attempts,
              new SaidAttempt({ number: 4, outcome: "Responded", status: 200 }),
            ],
          }),
        ],
      }),
    });
    expect(extra.finding).toBe(
      "Settled (retry): the service says attempt 4 was made; it never arrived.",
    );
  });

  test("once everything has arrived, the API is read; until then nobody asks", () => {
    const world = perfect(plan);
    const waiting = run(plan, {
      arrivals: world.arrivals.slice(0, 1),
      said: null,
      now: plus(first, 5),
    });
    expect(waiting.needsApi).toBe(false);
    const done = run(plan, { said: null });
    expect(done.verdict).toBe("open");
    expect(done.needsApi).toBe(true);
    expect(done.wakeAt).toEqual(world.now);
  });

  test("an API still saying pending is read again, and wrong at the deadline", () => {
    const world = perfect(plan);
    const delivery = world.said.deliveries[0];
    if (delivery === undefined) throw new Error("no delivery");
    const pending = new Said({
      readAt: world.said.readAt,
      deliveries: [new SaidDelivery({ ...delivery, status: "pending" })],
    });
    expect(run(plan, { said: pending }).needsApi).toBe(true);
    const late = run(plan, { said: pending, now: sentOf(plan).deadline });
    expect(late.finding).toBe(
      "Settled (retry): the service still says pending.",
    );
  });
});

describe("sent", () => {
  const plan = planFor(steady);

  test("ingest refusing a webhook is wrong at once", () => {
    const result = run(plan, {
      event: { ingestStatus: 503 },
      arrivals: [],
      said: null,
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe("Sent: ingest answered 503.");
    expect(result.steps).toHaveLength(1);
  });

  test("a refusal says what ingest said with it", () => {
    const result = run(plan, {
      event: {
        ingestStatus: 403,
        ingestError: "This environment is suspended",
      },
      arrivals: [],
      said: null,
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe(
      "Sent: ingest answered 403: This environment is suspended.",
    );
    expect(result.steps[0]?.saw).toBe("Answered 403.");
  });

  test("a 200 whose answer arrived and is not the request and its deliveries is the service's fault", () => {
    const result = run(plan, {
      event: {
        ingestAnswer: "malformed",
        ingestError: "its answer had no request id and deliveries",
        requestId: null,
        deliveryIds: null,
      },
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe(
      "Sent: ingest answered 200 without the request it stored.",
    );
    expect(result.steps[0]?.saw).toBe(
      "Answered 200, but not with the request it stored and its deliveries: its answer had no request id and deliveries.",
    );
  });

  test("a 200 whose answer was cut off is not the service's fault, and the API is read for it, sampled or not", () => {
    const unsampled = planFor(steady, { readApi: false });
    const event = {
      ingestAnswer: "unreadable" as const,
      ingestError: "its answer did not finish within 20 seconds",
      requestId: null,
      deliveryIds: null,
    };
    const unread = run(unsampled, { event, said: null });
    expect(unread.steps[0]?.verdict).toBe("right");
    expect(unread.verdict).toBe("open");
    expect(unread.needsApi).toBe(true);
    expect(unread.steps.map((step) => step.name)).toContain("Settled");
    // It cannot pass on its arrivals alone: only with the API's account.
    const read = run(unsampled, { event });
    expect(read.verdict).toBe("right");
  });

  test("ingest's answer not recorded, nothing arrived: open, never the service's fault", () => {
    const event = { ingestStatus: null, requestId: null, deliveryIds: null };
    for (const seconds of [10, 90, 600]) {
      const result = run(plan, {
        event,
        arrivals: [],
        said: null,
        now: plus(noon, seconds),
      });
      expect(result.verdict).toBe("open");
      expect(result.finding).toBeNull();
      // Looked at again within a minute, never at once in a loop.
      expect(DateTime.toEpochMillis(result.wakeAt)).toBeGreaterThan(
        DateTime.toEpochMillis(plus(noon, seconds)),
      );
    }
  });

  test("ingest's answer not recorded, nothing arrived, past the deadline: still open, never wrong", () => {
    const event = { ingestStatus: null, requestId: null, deliveryIds: null };
    const deadline = deadlineOf(plan, noon);
    for (const now of [plus(deadline, -1), deadline, plus(deadline, 3600)]) {
      const result = run(plan, { event, arrivals: [], said: null, now });
      expect(result.verdict).toBe("open");
      expect(result.finding).toBeNull();
      expect(result.steps.map((step) => step.verdict)).toEqual(["open"]);
      expect(result.needsApi).toBe(false);
      // Looked at again at the deadline, when the checker may forget it,
      // and within a minute after.
      expect(DateTime.toEpochMillis(result.wakeAt)).toBe(
        DateTime.toEpochMillis(now) < DateTime.toEpochMillis(deadline)
          ? DateTime.toEpochMillis(deadline)
          : DateTime.toEpochMillis(plus(now, 60)),
      );
    }
  });

  test("ingest's answer not recorded, but attempts arrived: judged on them", () => {
    const world = perfect(plan);
    const result = run(plan, {
      event: { ingestStatus: null, requestId: "req_1", deliveryIds: null },
    });
    expect(result.verdict).toBe("right");
    expect(result.steps[0]?.saw).toBe(
      "Acme did not record ingest's answer, but attempts of it arrived.",
    );
    // What arrived is still held to everything else.
    const late = run(plan, {
      event: { ingestStatus: null, requestId: "req_1", deliveryIds: null },
      arrivals: world.arrivals.map(
        (one) => new Arrival({ ...one, arrivedAt: plus(noon, 100) }),
      ),
    });
    expect(late.finding).toBe("Attempt 1 (steady): 55 s late.");
  });

  describe("ingest giving no answer at all", () => {
    const silent = {
      ingestStatus: 0,
      ingestError: "the connection closed before an answer",
      ingestAnswer: null,
      requestId: null,
      deliveryIds: null,
    } as const;
    // The first attempt's window (45 s) and the grace after it (600 s).
    const givenUp = plus(noon, 45 + 600);

    test("attempts arrived: it was stored, and is judged on them", () => {
      // The request id is the one its attempts carry (`Checker.ts`).
      const result = run(plan, { event: { ...silent, requestId: "req_1" } });
      expect(wrongSteps(result)).toEqual([]);
      expect(result.verdict).toBe("right");
      expect(result.steps[0]?.verdict).toBe("right");
      expect(result.steps[0]?.saw).toBe(
        "Ingest did not answer (the connection closed before an answer), but attempts of it arrived.",
      );
      // And held to everything else.
      const late = run(plan, {
        event: { ...silent, requestId: "req_1" },
        arrivals: perfect(plan).arrivals.map(
          (one) => new Arrival({ ...one, arrivedAt: plus(noon, 100) }),
        ),
      });
      expect(late.finding).toBe("Attempt 1 (steady): 55 s late.");
    });

    test("nothing arrived yet, the first attempt still awaited: open, until it must have come", () => {
      for (const seconds of [1, 60, 644]) {
        const result = run(plan, {
          event: silent,
          arrivals: [],
          said: null,
          now: plus(noon, seconds),
        });
        expect(result.verdict).toBe("open");
        expect(result.finding).toBeNull();
        expect(result.wakeAt).toEqual(givenUp);
        expect(result.steps[0]?.expectedBy).toEqual(givenUp);
      }
    });

    test("nothing arrived by the time a first attempt must have: wrong, the outage the canary is for", () => {
      for (const now of [givenUp, plus(givenUp, 60), deadlineOf(plan, noon)]) {
        const result = run(plan, {
          event: silent,
          arrivals: [],
          said: null,
          now,
        });
        expect(result.verdict).toBe("wrong");
        expect(result.finding).toBe(
          "Sent: ingest did not answer, and nothing arrived.",
        );
        expect(result.steps[0]?.saw).toBe(
          "No answer: the connection closed before an answer; and nothing arrived.",
        );
      }
    });
  });
});

describe("steady", () => {
  test("not sampled: right from its arrival alone, the API unread", () => {
    const plan = planFor(steady, { readApi: false });
    const result = run(plan, { said: null });
    expect(result.verdict).toBe("right");
    expect(result.needsApi).toBe(false);
    expect(result.steps.map((step) => step.name)).toEqual([
      "Sent",
      "Routed",
      "Attempt 1",
      "Intact",
    ]);
    expect(result.firstAttemptMillis).toBe(2000);
  });

  test("not sampled, but looking wrong: the API is read", () => {
    const plan = planFor(steady, { readApi: false });
    const world = perfect(plan);
    const result = run(plan, {
      said: null,
      arrivals: world.arrivals.map(
        (one) => new Arrival({ ...one, bodyHash: "bbbb" }),
      ),
    });
    expect(result.verdict).toBe("wrong");
    expect(result.needsApi).toBe(true);
  });

  test("a first attempt later than the service allows", () => {
    const plan = planFor(steady);
    const result = run(plan, {
      arrivals: [arrival("steady", 1, plus(noon, 60), { status: 200 })],
    });
    expect(result.finding).toBe("Attempt 1 (steady): 15 s late.");
  });
});

describe("fan-out", () => {
  const plan = planFor(fanOut);

  test("a destination that never got its delivery", () => {
    const world = perfect(plan);
    const result = run(plan, {
      arrivals: world.arrivals.filter((one) => one.receiver !== "fan-out-b"),
      said: null,
      now: plus(noon, 45 + 601),
    });
    expect(result.finding).toBe("Attempt 1 (fan-out-b): never arrived.");
  });

  test("two deliveries to one destination, or one to a stranger", () => {
    const world = perfect(plan);
    const doubled = run(plan, {
      arrivals: [
        ...world.arrivals,
        arrival(
          "fan-out-a",
          1,
          plus(noon, 3),
          { status: 200 },
          { deliveryId: "dlv_other" },
        ),
      ],
    });
    expect(doubled.finding).toBe(
      "Routed: more than one delivery arrived at fan-out-a.",
    );
    const stranger = run(plan, {
      arrivals: [
        ...world.arrivals,
        arrival("steady", 1, plus(noon, 3), { status: 404 }),
      ],
    });
    expect(stranger.finding).toBe(
      "Routed: a delivery arrived at steady, which its source is not connected to.",
    );
  });

  test("ingest making fewer deliveries than the routing has", () => {
    const result = run(plan, { event: { deliveryIds: ["dlv_fan-out-a"] } });
    expect(result.finding).toBe("Routed: ingest made 1 delivery, not 3.");
  });
});

describe("timeout", () => {
  const plan = planFor(timeout);

  test("its first attempt must be recorded as timed out", () => {
    const world = perfect(plan);
    expect(run(plan).verdict).toBe("right");
    const delivery = world.said.deliveries[0];
    if (delivery === undefined) throw new Error("no delivery");
    const result = run(plan, {
      said: new Said({
        readAt: world.said.readAt,
        deliveries: [
          new SaidDelivery({
            ...delivery,
            attempts: delivery.attempts.map((one) =>
              one.number === 1
                ? new SaidAttempt({
                    number: 1,
                    outcome: "Responded",
                    status: 200,
                  })
                : one,
            ),
          }),
        ],
      }),
    });
    expect(result.finding).toBe(
      "Attempt 1 (timeout): the service recorded it as responded 200; it timed out.",
    );
  });

  test("its retry waits from when the attempt timed out, not from its answer", () => {
    // Timed out 2 s after it arrived, so the 30 s wait ends 32 s after it.
    const arrivals = [
      arrival("timeout", 1, plus(noon, 2), { status: 200, delaySeconds: 5 }),
      arrival("timeout", 2, plus(noon, 2 + 2 + 29), { status: 200 }),
    ];
    expect(run(plan, { arrivals }).verdict).toBe("right");
    const early = [
      arrivals[0] as Arrival,
      arrival("timeout", 2, plus(noon, 2 + 2 + 25), { status: 200 }),
    ];
    expect(run(plan, { arrivals: early }).finding).toBe(
      "Attempt 2 (timeout): 5 s early.",
    );
  });
});

describe("replay", () => {
  const plan = planFor(replay);

  test("once the service says delivered, it asks for the replay", () => {
    const world = perfect(plan);
    const first = world.arrivals.slice(0, 1);
    const said = new Said({
      readAt: DateTime.toEpochMillis(plus(noon, 30)),
      deliveries: [
        new SaidDelivery({
          id: "dlv_replay",
          destination: "replay",
          status: "delivered",
          attemptCount: 1,
          attempts: [
            new SaidAttempt({ number: 1, outcome: "Responded", status: 200 }),
          ],
        }),
      ],
    });
    const unread = run(plan, {
      arrivals: first,
      said: null,
      event: { replayedAt: null },
      now: plus(noon, 20),
    });
    expect(unread.needsApi).toBe(true);
    expect(unread.needsReplay).toBeNull();
    const result = run(plan, {
      arrivals: first,
      said,
      event: { replayedAt: null },
      now: plus(noon, 31),
    });
    expect(result.verdict).toBe("open");
    expect(result.needsReplay).toBe("dlv_replay");
  });

  test("the replayed attempt must come, with the same delivery id", () => {
    const world = perfect(plan);
    const missing = run(plan, {
      arrivals: world.arrivals.slice(0, 1),
      said: null,
      now: plus(world.replayedAt ?? noon, 45 + 601),
    });
    expect(missing.finding).toBe("Attempt 2 (replay): never arrived.");
  });

  test("a replayed attempt that failed must not be called delivered", () => {
    // Answered 200 the first time, and 500 when replayed.
    const failing = planOf(
      {
        ...replay,
        receivers: [
          {
            name: "replay",
            answers: new Fixed({ answers: [answer(200)], then: answer(500) }),
          },
        ],
      },
      { body: "json", bodyHash, waits: [30, 120], readApi: true },
    );
    const world = perfect(failing);
    const arrivals = world.arrivals.map((one) =>
      one.attempt === 2 ? new Arrival({ ...one, answeredStatus: 500 }) : one,
    );
    const said = (status: string) =>
      new Said({
        readAt: world.said.readAt,
        deliveries: [
          new SaidDelivery({
            id: "dlv_replay",
            destination: "replay",
            status,
            attemptCount: 2,
            attempts: [
              new SaidAttempt({ number: 1, outcome: "Responded", status: 200 }),
              new SaidAttempt({ number: 2, outcome: "Responded", status: 500 }),
            ],
          }),
        ],
      });
    const delivered = run(failing, { arrivals, said: said("delivered") });
    expect(delivered.verdict).toBe("wrong");
    expect(delivered.finding).toBe(
      "Settled (replay): the service says delivered, though the replayed attempt failed.",
    );
    // Retried, as it should be: not judged further, open to its deadline.
    expect(run(failing, { arrivals, said: said("pending") }).verdict).toBe(
      "open",
    );
    // And a timely 2xx still comes out right.
    expect(run(plan).verdict).toBe("right");
  });

  test("a replayed attempt that failed asks for the API again, so the Settled step can say what the service says", () => {
    const failing = planOf(
      {
        ...replay,
        receivers: [
          {
            name: "replay",
            answers: new Fixed({ answers: [answer(200)], then: answer(500) }),
          },
        ],
      },
      { body: "json", bodyHash, waits: [30, 120], readApi: true },
    );
    const world = perfect(failing);
    const arrivals = world.arrivals.map((one) =>
      one.attempt === 2 ? new Arrival({ ...one, answeredStatus: 500 }) : one,
    );
    const replayedAttempt = arrivals.find((one) => one.attempt === 2);
    if (replayedAttempt === undefined) throw new Error("no replayed attempt");
    // Read when it was delivered, before the replay: not fresh.
    const stale = new Said({
      readAt: DateTime.toEpochMillis(replayedAttempt.arrivedAt) - 30_000,
      deliveries: [
        new SaidDelivery({
          id: "dlv_replay",
          destination: "replay",
          status: "delivered",
          attemptCount: 1,
          attempts: [
            new SaidAttempt({ number: 1, outcome: "Responded", status: 200 }),
          ],
        }),
      ],
    });
    const result = run(failing, { arrivals, said: stale });
    expect(result.verdict).toBe("open");
    expect(result.needsApi).toBe(true);
    expect(result.wakeAt).toEqual(world.now);
  });

  test("a replay asked for and its outcome lost: judged from its claim if its attempt arrives, never the service's fault if none does", () => {
    const world = perfect(plan);
    const claimed = world.replayedAt ?? noon;
    // Its attempt arrived: judged as replayed when it was claimed.
    const arrived = run(plan, {
      event: { replayedAt: null, replayClaimedAt: claimed },
    });
    expect(arrived.verdict).toBe("right");
    expect(arrived.needsReplay).toBeNull();
    expect(arrived.steps.find((step) => step.name === "Replay")?.saw).toBe(
      "Acme kept no answer to its replay that says whether it was made, but the replayed attempt arrived.",
    );
    // Nothing yet: waited for, never asked for again.
    const first = world.arrivals.slice(0, 1);
    const waiting = run(plan, {
      arrivals: first,
      event: { replayedAt: null, replayClaimedAt: claimed },
      now: plus(claimed, 60),
    });
    expect(waiting.verdict).toBe("open");
    expect(waiting.needsReplay).toBeNull();
    expect(waiting.wakeAt).toEqual(plus(claimed, 30 + 45 + 600));
    // Nothing ever: the replay is not judged, and the event is not wrong.
    const settled = new Said({
      readAt: DateTime.toEpochMillis(plus(claimed, 700)),
      deliveries: [
        new SaidDelivery({
          id: "dlv_replay",
          destination: "replay",
          status: "delivered",
          attemptCount: 1,
          attempts: [
            new SaidAttempt({ number: 1, outcome: "Responded", status: 200 }),
          ],
        }),
      ],
    });
    const lost = run(plan, {
      arrivals: first,
      said: settled,
      event: { replayedAt: null, replayClaimedAt: claimed },
      now: plus(claimed, 30 + 45 + 600),
    });
    expect(wrongSteps(lost)).toEqual([]);
    expect(lost.verdict).toBe("right");
    expect(lost.steps.find((step) => step.name === "Replay")?.saw).toBe(
      "Acme kept no answer to its replay that says whether it was made, and no replayed attempt arrived: the replay is not judged.",
    );
  });

  test("a replay whose outcome is not known and whose attempt never arrived: the API is held only to the automatic attempts", () => {
    const world = perfect(plan);
    const claimed = world.replayedAt ?? noon;
    const first = world.arrivals.slice(0, 1);
    const now = plus(claimed, 30 + 45 + 600);
    const saidAs = (
      status: string,
      attempts: ReadonlyArray<SaidAttempt>,
      attemptCount = attempts.length,
    ) =>
      new Said({
        readAt: DateTime.toEpochMillis(plus(claimed, 700)),
        deliveries: [
          new SaidDelivery({
            id: "dlv_replay",
            destination: "replay",
            status,
            attemptCount,
            attempts,
          }),
        ],
      });
    const delivered = new SaidAttempt({
      number: 1,
      outcome: "Responded",
      status: 200,
    });
    const unreachable = new SaidAttempt({
      number: 2,
      outcome: "Unreachable",
      status: null,
    });
    const judged = (said: Said) =>
      run(plan, {
        arrivals: first,
        said,
        event: { replayedAt: null, replayClaimedAt: claimed },
        now,
      });
    // The replay made and its attempt lost on the way: a second attempt
    // the API lists, a failed or pending status, are a replay's doing.
    for (const said of [
      saidAs("failed", [delivered, unreachable]),
      saidAs("delivered", [delivered, unreachable]),
      saidAs("pending", [delivered, unreachable]),
      saidAs("delivered", [delivered], 2),
    ]) {
      const result = judged(said);
      expect(wrongSteps(result)).toEqual([]);
      expect(result.verdict).toBe("right");
      expect(result.needsApi).toBe(false);
    }
    // What it says of the automatic attempts is still held to them.
    expect(
      judged(
        saidAs("failed", [
          new SaidAttempt({ number: 1, outcome: "Responded", status: 500 }),
          unreachable,
        ]),
      ).finding,
    ).toBe(
      "Attempt 1 (replay): the service recorded it as responded 500; it responded 200.",
    );
    const none = judged(saidAs("delivered", [], 0));
    expect(wrongSteps(none)).toEqual([
      "Attempt 1 replay: the service has no record of it",
      "Settled replay: the service counts 0 attempts",
    ]);
    // Only the replay is excused: an automatic attempt the API does not
    // list is waited for while it says pending, and wrong at the deadline.
    const unlisted = judged(saidAs("pending", [unreachable], 2));
    expect(wrongSteps(unlisted)).toEqual([]);
    expect(unlisted.verdict).toBe("open");
    expect(unlisted.needsApi).toBe(true);
    const deadline = deadlineOf(plan, noon);
    expect(DateTime.toEpochMillis(now)).toBeLessThan(
      DateTime.toEpochMillis(deadline),
    );
    const late = run(plan, {
      arrivals: first,
      said: saidAs("pending", [unreachable], 2),
      event: { replayedAt: null, replayClaimedAt: claimed },
      now: deadline,
    });
    expect(late.verdict).toBe("wrong");
    expect(late.finding).toBe(
      "Settled (replay): the service has no record of attempt 1.",
    );
    // From a settled answer it is wrong at once.
    const settled = judged(saidAs("delivered", [unreachable], 2));
    expect(settled.verdict).toBe("wrong");
    expect(wrongSteps(settled)).toEqual([
      "Attempt 1 replay: the service has no record of it",
      "Settled replay: the service has no record of attempt 1",
    ]);
    // A pending that lists the automatic attempts as they were still passes.
    const listed = judged(saidAs("pending", [delivered, unreachable]));
    expect(listed.verdict).toBe("right");
    expect(listed.needsApi).toBe(false);
    // A pending answer that has not yet counted or listed the attempt
    // that arrived is waited for, not called wrong for its count.
    const behind = judged(saidAs("pending", [], 0));
    expect(wrongSteps(behind)).toEqual([]);
    expect(behind.verdict).toBe("open");
    expect(behind.needsApi).toBe(true);
    const stillBehind = run(plan, {
      arrivals: first,
      said: saidAs("pending", [], 0),
      event: { replayedAt: null, replayClaimedAt: claimed },
      now: deadline,
    });
    expect(stillBehind.verdict).toBe("wrong");
    // With no attempt counted beyond the automatic ones, the replay made
    // none: pending, or delivered as attempt 1 left it, and nothing else.
    for (const status of ["pending", "delivered"]) {
      const result = judged(saidAs(status, [delivered]));
      expect(wrongSteps(result)).toEqual([]);
      expect(result.verdict).toBe("right");
    }
    const failed = judged(saidAs("failed", [delivered]));
    expect(failed.verdict).toBe("wrong");
    expect(wrongSteps(failed)).toEqual([
      "Settled replay: the service says failed",
    ]);
    // And an observed replay is judged as it always was.
    const observed = run(plan, {
      arrivals: first,
      said: saidAs("delivered", [delivered, unreachable]),
      event: { replayedAt: claimed },
      now,
    });
    expect(observed.verdict).toBe("wrong");
  });

  test("a replay the service refused", () => {
    const result = run(plan, {
      arrivals: perfect(plan).arrivals.slice(0, 1),
      event: {
        replayedAt: null,
        replayError: "You do not have access to this environment.",
      },
    });
    expect(result.finding).toBe("Replay (replay): the replay was refused.");
  });
});

describe("verified", () => {
  const plan = planFor(verified);
  const first = plus(noon, 2);
  /** Attempt 1 refused, attempt 2 a wait later; each signed as `sign` says. */
  const attempts = (
    sign: (
      attempt: number,
      moment: DateTime.Utc,
    ) => Partial<ConstructorParameters<typeof ArrivedSignatures>[0]>,
  ) =>
    [first, plus(first, 32)].map((moment, index) =>
      arrival("verified", index + 1, moment, answer(index === 0 ? 500 : 200), {
        signatures: freshlySigned("verified", moment, sign(index + 1, moment)),
      }),
    );
  const seconds = (moment: DateTime.Utc) =>
    Math.floor(DateTime.toEpochMillis(moment) / 1000);

  test("a Stripe signature older than Stripe's check allows is wrong", () => {
    const result = run(plan, {
      arrivals: attempts((attempt, moment) =>
        attempt === 2 ? { providerTimestamp: seconds(moment) - 301 } : {},
      ),
    });
    expect(result.finding).toBe(
      "Signed (verified): attempt 2: its Stripe-Signature is 301 s old, past the 300 s a receiver's check allows.",
    );
  });

  test("a signature made well before its attempt arrived was not made fresh", () => {
    const result = run(plan, {
      arrivals: attempts((attempt, moment) =>
        attempt === 2 ? { webhookTimestamp: seconds(moment) - 90 } : {},
      ),
    });
    expect(result.finding).toBe(
      "Signed (verified): attempt 2: its webhook-timestamp was made 90 s before it arrived, not when it was sent.",
    );
  });

  test("a retry under another webhook-id is wrong", () => {
    const result = run(plan, {
      arrivals: attempts((attempt) =>
        attempt === 2 ? { webhookId: "dlv_other" } : {},
      ),
    });
    expect(result.finding).toBe(
      "Signed (verified): attempt 2: its webhook-id is not the first attempt's.",
    );
  });

  test("a Stripe signature that does not verify is wrong, and so is Intact", () => {
    const result = run(plan, {
      arrivals: attempts((attempt) =>
        attempt === 1 ? { providerMatches: false } : {},
      ).map((one, index) =>
        index === 0 ? new Arrival({ ...one, signatureOk: false }) : one,
      ),
    });
    expect(wrongSteps(result)).toEqual([
      "Intact verified: attempt 1: the signature no longer verifies",
      "Signed verified: attempt 1: its Stripe-Signature does not verify with the source's secret",
    ]);
  });

  test("x-durablehooks-verified that is not true is wrong", () => {
    const result = run(plan, {
      arrivals: attempts(() => ({ verified: "false" })),
    });
    expect(result.finding).toBe(
      "Signed (verified): attempt 1: x-durablehooks-verified is not true.",
    );
  });

  test("ours not checked because Acme could not read the secret is Acme's, and not wrong", () => {
    const result = run(plan, {
      arrivals: attempts((attempt) =>
        attempt === 2 ? { ours: "unchecked" } : {},
      ),
    });
    expect(result.verdict).toBe("right");
    const signed = result.steps.find((one) => one.name === "Signed");
    expect(signed?.saw).toContain(
      "Acme could not read the destination's signing secret when attempt 2 arrived",
    );
    expect(signed?.saw).toContain("Acme's failing, not the service's");
    // Only the signature that was checked is said to have verified.
    expect(signed?.saw).not.toContain("each verifying");
    expect(signed?.saw).toContain(
      "the service's own signature verified on attempt 1",
    );
  });

  test("an attempt whose signatures Acme kept no record of is said as not checked, and never made the service's failing", () => {
    const signed = attempts(() => ({}));
    const second = signed[1];
    if (second === undefined) throw new Error("two attempts");
    const { signatures: _, ...unrecorded } = second;
    const result = run(plan, {
      arrivals: [signed[0] as Arrival, new Arrival(unrecorded)],
    });
    const step = result.steps.find((one) => one.name === "Signed");
    expect(step?.verdict).toBe("right");
    expect(step?.saw).toContain("The attempt carried");
    expect(step?.saw).not.toContain("Both attempts carried");
    expect(step?.saw).toContain(
      "Acme kept no record of what the signatures on attempt 2 came to",
    );
    expect(step?.saw).toContain("Acme's failing, not the service's");
    expect(result.verdict).not.toBe("wrong");
  });
});

describe("forged", () => {
  const plan = planFor(forged);
  const deadline = deadlineOf(plan, noon);

  test("held as it must be: right only once its deadline has passed with nothing delivered", () => {
    const before = run(plan, { now: plus(noon, 120) });
    expect(before.verdict).toBe("open");
    expect(DateTime.toEpochMillis(before.wakeAt)).toBe(
      DateTime.toEpochMillis(deadline),
    );
    expect(run(plan).verdict).toBe("right");
  });

  test("the API is read for the request it held, once ingest has named it", () => {
    const result = run(plan, { said: null, now: plus(noon, 5) });
    expect(result.needsApi).toBe(true);
    expect(result.verdict).toBe("open");
  });

  test("an attempt that arrives is the worst thing, and said so", () => {
    const result = run(plan, {
      arrivals: [arrival("forged", 1, plus(noon, 2), answer(200))],
    });
    expect(result.verdict).toBe("wrong");
    expect(result.finding).toBe(
      "Not delivered: a forged webhook was delivered to forged, though its signature does not match its body.",
    );
  });

  test("held in report mode, or given a delivery, by the API's account, is wrong", () => {
    const reported = run(plan, {
      said: new Said({
        readAt: DateTime.toEpochMillis(plus(noon, 30)),
        deliveries: [],
        request: new SaidRequest({
          verification: new SaidVerification({
            status: "failed",
            mode: "report",
            reason: "NoMatch",
          }),
        }),
      }),
    });
    expect(reported.finding).toBe(
      "Held: the service says it failed in report mode, so it is delivered.",
    );
  });

  test("a 401 that does not name the request it held is wrong", () => {
    const result = run(plan, { event: { requestId: null } });
    expect(result.finding).toBe(
      "Held: ingest's 401 did not name the request it held.",
    );
  });

  test("a 401 that does not name the request is judged at the deadline, so a delivery after it is still said", () => {
    const early = run(plan, { event: { requestId: null }, now: plus(noon, 5) });
    expect(early.verdict).toBe("open");
    const delivered = run(plan, {
      event: { requestId: null },
      arrivals: [arrival("forged", 1, plus(noon, 60), answer(200))],
    });
    expect(wrongSteps(delivered)).toEqual([
      "Not delivered: a forged webhook was delivered to forged, though its signature does not match its body",
      "Held: ingest's 401 did not name the request it held",
    ]);
  });

  test("a status that is not 401 is wrong, and says which", () => {
    const result = run(plan, {
      event: { ingestStatus: 403, requestId: null },
    });
    expect(result.finding).toBe(
      "Sent: ingest answered 403 to a forged webhook, not 401.",
    );
  });

  test("an answer Acme did not record, with nothing arrived, is never wrong", () => {
    const result = run(plan, {
      event: { ingestStatus: null, requestId: null },
      said: null,
    });
    expect(result.verdict).toBe("open");
  });
});
