/**
 * The check: what was expected of an event (its plan), what Acme saw (the
 * arrivals at its receivers) and what the service's API says (`Said`),
 * turned into steps and a verdict. Pure: given the same three and the same
 * moment, it says the same thing, so the checker can run it as often as
 * it likes and the tests can give it any sequence they want.
 *
 * The windows are worked out from what happened, as the service's
 * documentation promises them: the first attempt soon after the event was
 * sent; each retry after its wait from when the attempt before it was
 * answered (or timed out), and no later than the wait, its jitter and the
 * slack; nothing after an attempt that succeeded, or after the last the
 * schedule allows; the replayed attempt soon after the replay. What a
 * receiver answered is Acme's own doing, read from the arrival, so an
 * outage's answers, which depend on when an attempt lands, are judged as
 * they fell.
 *
 * An event is `open` until every step is right or one is wrong, or its
 * deadline passes, when whatever is still open is wrong. A `wrong` stays
 * wrong; a `right` is checked again if anything arrives for it later
 * (`Ledger.arrive`), so an attempt that should not have been made is
 * still judged.
 *
 * Acme's own failings are never the service's: an event whose sending Acme
 * did not record is judged on what arrived for it, and is never wrong for
 * the answer Acme lost (the Sent step): with nothing arrived it stays open,
 * past its deadline too, until the checker forgets it; nor is one whose replay Acme asked
 * for and kept no answer of that says whether it was made (the Replay step).
 * But what the service failed to do is said: an event ingest gave no
 * answer to at all is judged on its attempts if any arrived, and is wrong
 * if none had by the time the first must have. Every sentence
 * here is short and carries no clock time and no body or header value:
 * the moments are beside it, as times, for the reader to format.
 */
import { CanaryStep, type CanaryVerdict } from "@durablehooks/api/Canary";
import { DateTime, Duration } from "effect";
import { answerFor, isSuccess, phrase, planPhrase } from "./Answer.ts";
import type { Arrival } from "./Arrival.ts";
import type { Plan, PlannedDestination } from "./Plan.ts";
import { maxJitter } from "./RetryWaits.ts";
import type { Said, SaidAttempt, SaidDelivery } from "./Said.ts";

/** An event as it was sent, and what has been done to it since. */
export interface Sent {
  readonly sentAt: DateTime.Utc;
  readonly deadline: DateTime.Utc;
  readonly plan: Plan;
  /** Ingest's status; `0` for no answer at all; `null` while none is recorded. */
  readonly ingestStatus: number | null;
  readonly ingestError: string | null;
  /** What became of ingest's answer (`Service.ts`); `null` when nothing answered or none is recorded. */
  readonly ingestAnswer: "read" | "malformed" | "unreadable" | null;
  readonly requestId: string | null;
  /** The deliveries ingest said it made; `null` when it did not say. */
  readonly deliveryIds: ReadonlyArray<string> | null;
  readonly replayedAt: DateTime.Utc | null;
  /**
   * When Acme claimed the replay, just before asking for it. With neither
   * `replayedAt` nor `replayError`, its outcome was never recorded: it may
   * or may not have reached the service.
   */
  readonly replayClaimedAt: DateTime.Utc | null;
  readonly replayError: string | null;
}

export interface CheckInput {
  readonly event: Sent;
  readonly arrivals: ReadonlyArray<Arrival>;
  readonly said: Said | null;
  readonly now: DateTime.Utc;
}

export interface CheckResult {
  readonly verdict: CanaryVerdict;
  readonly finding: string | null;
  readonly steps: ReadonlyArray<CanaryStep>;
  /** While open: when the check could next say something new by itself. */
  readonly wakeAt: DateTime.Utc;
  /** From sending to the first attempt's arrival, at the quickest destination. */
  readonly firstAttemptMillis: number | null;
  readonly repeats: number;
  /** The API should be read for it now. */
  readonly needsApi: boolean;
  /** The delivery to replay now, if one should be. */
  readonly needsReplay: string | null;
}

/** How long ingest is given to answer before its silence is wrong. */
const ingestWithin = Duration.minutes(1);

/**
 * How long after its claim a replay whose outcome Acme did not record is
 * surely over: the service adapter gives a call 20 seconds.
 */
const replayClaimSeconds = 30;

/**
 * Whether the API must be read for the event: its plan says so (every
 * event a run sends; once, only a sample of the `steady` ones), or
 * ingest's answer never arrived whole, so which deliveries it made is
 * known only from the API.
 */
const readsApi = (event: Sent): boolean =>
  event.plan.readApi ||
  (event.ingestStatus === 200 && event.ingestAnswer === "unreadable");

const millis = DateTime.toEpochMillis;
const plus = (moment: DateTime.Utc, seconds: number) =>
  DateTime.addDuration(moment, Duration.millis(Math.round(seconds * 1000)));

/**
 * Until when an event ingest gave no answer to is waited for: as long as
 * its first attempt is, its window and the grace after it.
 */
const silentUntil = (event: Sent): DateTime.Utc =>
  plus(
    event.sentAt,
    event.plan.limits.firstWithinSeconds + event.plan.limits.graceSeconds,
  );
const secondsBetween = (from: DateTime.Utc, to: DateTime.Utc) =>
  (millis(to) - millis(from)) / 1000;
const earliest = (moments: ReadonlyArray<DateTime.Utc>) =>
  moments.reduce((a, b) => (millis(b) < millis(a) ? b : a));

/** `a`, `a and b`, `a, b and c`. */
export const listed = (names: ReadonlyArray<string>): string =>
  names.length <= 1
    ? (names[0] ?? "nothing")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

type Fields = {
  readonly name: string;
  readonly destination?: string | null;
  readonly expected: string;
  readonly expectedFrom?: DateTime.Utc | null;
  readonly expectedBy?: DateTime.Utc | null;
  readonly saw?: string | null;
  readonly sawAt?: DateTime.Utc | null;
  readonly said?: string | null;
  readonly verdict: CanaryVerdict;
  readonly finding?: string | null;
};

const step = (fields: Fields): CanaryStep =>
  new CanaryStep({
    name: fields.name,
    destination: fields.destination ?? null,
    expected: fields.expected,
    expectedFrom: fields.expectedFrom ?? null,
    expectedBy: fields.expectedBy ?? null,
    saw: fields.saw ?? null,
    sawAt: fields.sawAt ?? null,
    said: fields.said ?? null,
    verdict: fields.verdict,
    finding: fields.finding ?? null,
  });

/** The answer the service saw: a 2xx given in time succeeds, a late one timed out. */
const succeededFor = (arrival: Arrival, destination: PlannedDestination) =>
  isSuccess(arrival.answeredStatus) &&
  arrival.answeredDelaySeconds < destination.timeoutSeconds;

const timedOut = (arrival: Arrival, destination: PlannedDestination) =>
  arrival.answeredDelaySeconds >= destination.timeoutSeconds;

/** When the service had its answer, or gave up waiting for one. */
const answeredAt = (arrival: Arrival, destination: PlannedDestination) =>
  plus(
    arrival.arrivedAt,
    Math.min(arrival.answeredDelaySeconds, destination.timeoutSeconds),
  );

const answerSaw = (arrival: Arrival): string => {
  const answered = {
    status: arrival.answeredStatus,
    delaySeconds: arrival.answeredDelaySeconds,
  };
  const repeats =
    arrival.repeats > 0
      ? ` It arrived ${plural(arrival.repeats + 1, "time")}.`
      : "";
  return `Arrived, ${phrase(answered)}.${repeats}`;
};

const attemptSaid = (attempt: SaidAttempt): string => {
  switch (attempt.outcome) {
    case "Responded":
      return `Responded ${attempt.status ?? "?"}.`;
    case "TimedOut":
      return "Timed out.";
    case "Unreachable":
      return "Unreachable.";
    default:
      return `${attempt.outcome}.`;
  }
};

/** Whether what the API recorded of an attempt agrees with how it was answered. */
const agrees = (
  attempt: SaidAttempt,
  arrival: Arrival,
  destination: PlannedDestination,
): boolean =>
  timedOut(arrival, destination)
    ? attempt.outcome === "TimedOut"
    : attempt.outcome === "Responded" &&
      attempt.status === arrival.answeredStatus;

const recordedAs = (arrival: Arrival, destination: PlannedDestination) =>
  timedOut(arrival, destination)
    ? "timed out"
    : `responded ${arrival.answeredStatus}`;

/** What one destination's attempts come to. */
interface Chain {
  readonly steps: ReadonlyArray<CanaryStep>;
  /** Acme's arrivals have reached the end the plan allows: nothing more is to come. */
  readonly done: boolean;
  /** How it settles by what arrived: `null` until done. */
  readonly settled: "delivered" | "failed" | null;
  /** The attempts it settles with, the replayed one included. */
  readonly attempts: number;
  /** Moments a step is waiting for. */
  readonly waits: ReadonlyArray<DateTime.Utc>;
  readonly deliveryId: string | null;
  readonly replayDue: string | null;
  readonly apiDue: boolean;
  /** The replayed attempt arrived and did not succeed. */
  readonly replayFailed: boolean;
  /**
   * Asked for, with no answer kept that says whether it was made, and no
   * replayed attempt arrived: what the API says of it is not held against
   * the service.
   */
  readonly replayUnobserved: boolean;
  readonly lastAnswer: DateTime.Utc | null;
}

const chainOf = (
  input: CheckInput,
  destination: PlannedDestination,
  said: SaidDelivery | undefined,
  saidSettled: boolean,
): Chain => {
  const { event, now } = input;
  const { plan } = event;
  const { limits } = plan;
  const mine = input.arrivals.filter(
    (arrival) => arrival.receiver === destination.receiver,
  );
  const byAttempt = new Map<number, Arrival>();
  for (const arrival of [...mine].sort(
    (a, b) => millis(a.arrivedAt) - millis(b.arrivedAt),
  )) {
    if (arrival.attempt !== null && !byAttempt.has(arrival.attempt)) {
      byAttempt.set(arrival.attempt, arrival);
    }
  }
  const steps: Array<CanaryStep> = [];
  const waits: Array<DateTime.Utc> = [];
  const pastDeadline = millis(now) >= millis(event.deadline);
  const name = destination.receiver;
  let lastAnswer: DateTime.Utc | null = null;

  const saidOf = (number: number): string | null => {
    const recorded = said?.attempts.find(
      (attempt) => attempt.number === number,
    );
    if (recorded !== undefined) {
      return attemptSaid(recorded);
    }
    return said !== undefined && saidSettled ? "No record of it." : null;
  };

  /**
   * Judges attempt `number`, expected in [from, by]. Returns the arrival,
   * or `undefined` when it has not arrived (a step open or wrong is added).
   */
  const judge = (
    number: number,
    expected: string,
    from: DateTime.Utc,
    by: DateTime.Utc,
  ): Arrival | undefined => {
    const arrival = byAttempt.get(number);
    const stepName = `Attempt ${number}`;
    if (arrival === undefined) {
      const later = [...byAttempt.keys()].some((other) => other > number);
      // Past its window it is still waited for a while, so one that comes
      // late is said to be late, and by how much.
      const givenUp = plus(by, limits.graceSeconds);
      const overdue = millis(now) > millis(givenUp) || pastDeadline;
      if (!overdue) {
        waits.push(millis(now) <= millis(by) ? by : givenUp);
      }
      steps.push(
        step({
          name: stepName,
          destination: name,
          expected,
          expectedFrom: from,
          expectedBy: by,
          said: saidOf(number),
          verdict: overdue || later ? "wrong" : "open",
          finding: later
            ? `never arrived, though attempt ${number + 1} did`
            : overdue
              ? "never arrived"
              : null,
        }),
      );
      return undefined;
    }
    const early = secondsBetween(arrival.arrivedAt, from);
    const late = secondsBetween(by, arrival.arrivedAt);
    const recorded = said?.attempts.find(
      (attempt) => attempt.number === number,
    );
    const disagrees =
      recorded !== undefined && !agrees(recorded, arrival, destination);
    const missingFromApi =
      recorded === undefined && said !== undefined && saidSettled;
    const finding =
      early > limits.earlySeconds
        ? `${Math.round(early)} s early`
        : late > 0
          ? `${Math.ceil(late)} s late`
          : disagrees
            ? `the service recorded it as ${attemptSaid(recorded).toLowerCase().replace(/\.$/, "")}; it ${recordedAs(arrival, destination)}`
            : missingFromApi
              ? "the service has no record of it"
              : null;
    steps.push(
      step({
        name: stepName,
        destination: name,
        expected,
        expectedFrom: from,
        expectedBy: by,
        saw: answerSaw(arrival),
        sawAt: arrival.arrivedAt,
        said: saidOf(number),
        verdict: finding === null ? "right" : "wrong",
        finding,
      }),
    );
    lastAnswer = answeredAt(arrival, destination);
    return arrival;
  };

  const expectedOf = (number: number) => {
    const answers = destination.answers;
    const timeout = destination.timeoutSeconds;
    if (answers._tag === "Outage") {
      return `Arrives, and is ${planPhrase(answers, number)}.`;
    }
    const answer = answerFor(answers, number, event.sentAt);
    const past =
      answer.delaySeconds >= timeout ? `, past its ${timeout} s timeout` : "";
    return `Arrives, and is ${phrase(answer)}${past}.`;
  };

  // The attempts the service makes by itself.
  let number = 1;
  let from = event.sentAt;
  let by = plus(event.sentAt, limits.firstWithinSeconds);
  let settled: "delivered" | "failed" | null = null;
  let lastAuto = 0;
  for (;;) {
    const arrival = judge(number, expectedOf(number), from, by);
    if (arrival === undefined) {
      break;
    }
    lastAuto = number;
    if (succeededFor(arrival, destination)) {
      settled = "delivered";
      break;
    }
    if (number > plan.waits.length) {
      settled = "failed";
      break;
    }
    const wait = plan.waits[number - 1] ?? 0;
    const base = answeredAt(arrival, destination);
    from = plus(base, wait);
    by = plus(base, Math.ceil(wait * (1 + maxJitter)) + limits.slackSeconds);
    number++;
  }

  const deliveryId =
    mine.find((arrival) => arrival.deliveryId !== null)?.deliveryId ?? null;
  let attempts = lastAuto;
  let done = settled !== null;
  let replayDue: string | null = null;
  let apiDue = false;
  let replayFailed = false;
  let replayUnobserved = false;

  // The replay, once the service agrees it was delivered.
  if (plan.replay && settled === "delivered") {
    const delivered = lastAuto;
    const confirmed =
      saidSettled && said !== undefined && said.status === "delivered";
    const replayStep = (fields: Omit<Fields, "name" | "expected">) =>
      step({
        name: "Replay",
        destination: name,
        expected:
          "Once the service says it was delivered, Acme replays it through the API.",
        ...fields,
      });
    // A replay claimed with no outcome kept (no answer, a status that is
    // not a refusal, or the tick stopped) may have reached the service: if its attempt arrived, it
    // did, and it is judged from the claim.
    const claimed =
      event.replayedAt === null && event.replayError === null
        ? event.replayClaimedAt
        : null;
    const replayArrived = [...byAttempt.keys()].some(
      (other) => other > delivered,
    );
    const replayedAt =
      event.replayedAt ?? (claimed !== null && replayArrived ? claimed : null);
    if (replayedAt !== null) {
      steps.push(
        replayStep({
          saw:
            event.replayedAt !== null
              ? "Replayed."
              : "Acme kept no answer to its replay that says whether it was made, but the replayed attempt arrived.",
          sawAt: replayedAt,
          verdict: "right",
        }),
      );
      const replayed = judge(
        delivered + 1,
        `Arrives after the replay, as attempt ${delivered + 1} of the same delivery, and is ${planPhrase(destination.answers, delivered + 1)}.`,
        replayedAt,
        plus(replayedAt, limits.firstWithinSeconds),
      );
      attempts = delivered + 1;
      done = replayed !== undefined;
      // A replayed attempt that did not succeed leaves the delivery to be
      // retried, so it must not be delivered. No scenario plans one, so
      // what follows it is not judged: it stays open to its deadline.
      if (replayed !== undefined && !succeededFor(replayed, destination)) {
        settled = null;
        done = false;
        replayFailed = true;
      }
    } else if (event.replayError !== null) {
      steps.push(
        replayStep({
          saw: `The replay was refused: ${event.replayError}`,
          verdict: "wrong",
          finding: "the replay was refused",
        }),
      );
    } else if (claimed !== null) {
      // Asked for, and whether it was made not known: never asked for
      // again, and never the service's fault. Its attempt is waited for;
      // if none comes, the replay is not judged, nor anything the API says
      // that only a replay would explain (the Settled step).
      const givenUp = plus(
        claimed,
        replayClaimSeconds + limits.firstWithinSeconds + limits.graceSeconds,
      );
      if (millis(now) < millis(givenUp) && !pastDeadline) {
        done = false;
        waits.push(givenUp);
        steps.push(
          replayStep({
            saw: "Asked for; Acme kept no answer that says whether it was made.",
            sawAt: claimed,
            verdict: "open",
          }),
        );
      } else {
        replayUnobserved = true;
        steps.push(
          replayStep({
            saw: "Acme kept no answer to its replay that says whether it was made, and no replayed attempt arrived: the replay is not judged.",
            sawAt: claimed,
            verdict: "right",
          }),
        );
      }
    } else {
      done = false;
      if (confirmed && deliveryId !== null) {
        replayDue = deliveryId;
      } else {
        apiDue = true;
      }
      steps.push(
        replayStep({
          verdict: pastDeadline ? "wrong" : "open",
          finding: pastDeadline ? "never replayed" : null,
        }),
      );
    }
  }

  // Attempts that should not have been made.
  const last = attempts;
  for (const arrival of mine) {
    if (arrival.attempt === null) {
      steps.push(
        step({
          name: "Attempt ?",
          destination: name,
          expected: "Every attempt says its number.",
          saw: "Arrived without x-durablehooks-attempt.",
          sawAt: arrival.arrivedAt,
          verdict: "wrong",
          finding: "arrived without its attempt number",
        }),
      );
    } else if (done && arrival.attempt > last) {
      steps.push(
        step({
          name: `Attempt ${arrival.attempt}`,
          destination: name,
          expected:
            settled === "delivered"
              ? `No attempt after attempt ${last}, which succeeded.`
              : `No attempt after attempt ${last}, the last the schedule allows.`,
          saw: answerSaw(arrival),
          sawAt: arrival.arrivedAt,
          said: saidOf(arrival.attempt),
          verdict: "wrong",
          finding: "should not have been made",
        }),
      );
    }
  }

  return {
    steps,
    done,
    settled,
    attempts,
    waits,
    deliveryId,
    replayDue,
    apiDue,
    replayFailed,
    replayUnobserved,
    lastAnswer,
  };
};

/** Whether every attempt arrived as it was sent. */
const intactStep = (
  input: CheckInput,
  destination: PlannedDestination,
  chainDone: boolean,
): CanaryStep => {
  const { event } = input;
  const { plan } = event;
  const mine = input.arrivals
    .filter((arrival) => arrival.receiver === destination.receiver)
    .sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0));
  const problems: Array<string> = [];
  for (const arrival of mine) {
    const which = `attempt ${arrival.attempt ?? "?"}`;
    if (arrival.bodyHash !== plan.bodyHash) {
      problems.push(`${which}: the body changed`);
    }
    if (!arrival.signatureOk) {
      problems.push(`${which}: the signature no longer verifies`);
    }
    if (arrival.missingHeaders.length > 0) {
      problems.push(
        `${which}: ${listed(arrival.missingHeaders)} did not arrive`,
      );
    }
    if (arrival.hopArrived) {
      problems.push(`${which}: ${plan.hopHeader} arrived`);
    }
    if (event.requestId !== null && arrival.requestId !== event.requestId) {
      problems.push(`${which}: it carries another request's id`);
    }
    if (arrival.deliveryId === null) {
      problems.push(`${which}: x-durablehooks-delivery-id did not arrive`);
    } else if (
      event.deliveryIds !== null &&
      !event.deliveryIds.includes(arrival.deliveryId)
    ) {
      problems.push(`${which}: its delivery id is not one ingest made`);
    }
  }
  const pastDeadline = millis(input.now) >= millis(event.deadline);
  const expected = `Every attempt carries the ${plan.body === "binary" ? "binary " : plan.body === "large" ? "large " : ""}body byte for byte, a signature that still verifies and the sender's headers, and not ${plan.hopHeader}.`;
  if (problems.length > 0) {
    return step({
      name: "Intact",
      destination: destination.receiver,
      expected,
      saw: `${problems.join("; ")}.`.replace(/^./, (first) =>
        first.toUpperCase(),
      ),
      verdict: "wrong",
      finding: problems[0] ?? null,
    });
  }
  if (mine.length === 0) {
    return step({
      name: "Intact",
      destination: destination.receiver,
      expected,
      verdict: pastDeadline ? "wrong" : "open",
      finding: pastDeadline ? "nothing arrived to check" : null,
    });
  }
  return step({
    name: "Intact",
    destination: destination.receiver,
    expected,
    saw:
      mine.length === 1
        ? "The attempt arrived intact."
        : mine.length === 2
          ? "Both attempts arrived intact."
          : `All ${mine.length} attempts arrived intact.`,
    verdict: chainDone ? "right" : "open",
  });
};

/** The first of attempts 1 to `attempts` the API does not list, if any. */
const unlisted = (said: SaidDelivery, attempts: number): number | null => {
  for (let number = 1; number <= attempts; number++) {
    if (!said.attempts.some((attempt) => attempt.number === number)) {
      return number;
    }
  }
  return null;
};

/** Every attempt a delivery took, in words, for the settled step. */
const settledStep = (
  input: CheckInput,
  destination: PlannedDestination,
  chain: Chain,
  said: SaidDelivery | undefined,
  saidFresh: boolean,
): CanaryStep => {
  const { event } = input;
  const pastDeadline = millis(input.now) >= millis(event.deadline);
  const name = destination.receiver;
  const expected =
    chain.settled === null
      ? "Settles as its attempts say."
      : chain.settled === "delivered"
        ? `Delivered, with ${plural(chain.attempts, "attempt")}.`
        : `Failed, with ${plural(chain.attempts, "attempt")}.`;
  const saw =
    chain.settled === null
      ? null
      : chain.settled === "delivered"
        ? `Attempt ${chain.attempts} succeeded, and no attempt followed it.`
        : `Attempt ${chain.attempts}, the last the schedule allows, failed.`;
  const saidText =
    input.said === null
      ? null
      : said === undefined
        ? `No delivery to ${name}.`
        : `${said.status.replace(/^./, (first) => first.toUpperCase())}, with ${plural(said.attemptCount, "attempt")}.`;
  const base = {
    name: "Settled",
    destination: name,
    expected,
    saw,
    sawAt: chain.lastAnswer,
    said: saidText,
  };
  if (
    chain.replayFailed &&
    said !== undefined &&
    saidFresh &&
    said.status === "delivered"
  ) {
    return step({
      ...base,
      verdict: "wrong",
      finding: "the service says delivered, though the replayed attempt failed",
    });
  }
  if (!chain.done) {
    return step({
      ...base,
      verdict: pastDeadline ? "wrong" : "open",
      finding: pastDeadline ? "not settled by the deadline" : null,
    });
  }
  if (!readsApi(event) && input.said === null) {
    return step({ ...base, verdict: "right" });
  }
  if (said === undefined || !saidFresh) {
    return step({
      ...base,
      verdict: pastDeadline ? "wrong" : "open",
      finding: pastDeadline
        ? said === undefined && input.said !== null
          ? "the service has no such delivery"
          : "the service was not read in time"
        : null,
    });
  }
  if (chain.replayUnobserved) {
    // A replay may have been made, and nothing of it arrived: the API is
    // held only to the automatic attempts. A later attempt it lists, or a
    // status that only a replay would explain, is not the service's fault.
    if (chain.deliveryId !== null && said.id !== chain.deliveryId) {
      return step({
        ...base,
        verdict: "wrong",
        finding: `the service lists another delivery for ${name} than the one that arrived`,
      });
    }
    // Only the replay is excused: every automatic attempt must be listed.
    // One missing from a pending answer is waited for, as it would be
    // without the replay, before its count is held to them; from a
    // settled one, or at the deadline, wrong.
    const missing = unlisted(said, chain.attempts);
    if (missing !== null && said.status === "pending" && !pastDeadline) {
      return step({ ...base, verdict: "open" });
    }
    if (said.attemptCount < chain.attempts) {
      return step({
        ...base,
        verdict: "wrong",
        finding: `the service counts ${plural(said.attemptCount, "attempt")}`,
      });
    }
    if (missing !== null) {
      return step({
        ...base,
        verdict: "wrong",
        finding: `the service has no record of attempt ${missing}`,
      });
    }
    // With no attempt counted beyond the automatic ones, the replay made
    // none: the delivery is pending (the replay reopened it) or as those
    // attempts settled it. A delivery fails only on an attempt it counts.
    if (
      said.attemptCount === chain.attempts &&
      said.status !== "pending" &&
      said.status !== chain.settled
    ) {
      return step({
        ...base,
        verdict: "wrong",
        finding: `the service says ${said.status}`,
      });
    }
    return step({ ...base, verdict: "right" });
  }
  if (said.status === "pending") {
    return step({
      ...base,
      verdict: pastDeadline ? "wrong" : "open",
      finding: pastDeadline ? "the service still says pending" : null,
    });
  }
  if (said.status !== chain.settled) {
    return step({
      ...base,
      verdict: "wrong",
      finding: `the service says ${said.status}`,
    });
  }
  // The delivery the API lists must be the one whose attempts arrived.
  if (chain.deliveryId !== null && said.id !== chain.deliveryId) {
    return step({
      ...base,
      verdict: "wrong",
      finding: `the service lists another delivery for ${name} than the one that arrived`,
    });
  }
  if (said.attemptCount !== chain.attempts) {
    const beyond = said.attempts
      .map((attempt) => attempt.number)
      .filter((number) => number > chain.attempts);
    return step({
      ...base,
      verdict: "wrong",
      finding:
        beyond.length > 0
          ? `the service says attempt ${beyond[0]} was made; it never arrived`
          : `the service counts ${plural(said.attemptCount, "attempt")}`,
    });
  }
  return step({ ...base, verdict: "right" });
};

const sentStep = (input: CheckInput): CanaryStep => {
  const { event } = input;
  const base = {
    name: "Sent",
    expected: "Ingest stores it and answers 200.",
    sawAt: event.sentAt,
  };
  if (event.ingestStatus === 200) {
    const detail =
      event.ingestError === null
        ? ""
        : `: ${event.ingestError.replace(/[.\s]+$/, "")}`;
    if (event.ingestAnswer === "malformed") {
      // It answered, whole, and not as it answers a webhook it stored.
      return step({
        ...base,
        saw: `Answered 200, but not with the request it stored and its deliveries${detail}.`,
        verdict: "wrong",
        finding: "ingest answered 200 without the request it stored",
      });
    }
    if (event.ingestAnswer === "unreadable") {
      // Its answer was cut off on the way, which may be the network's
      // doing: which deliveries it made is read from the API instead.
      return step({
        ...base,
        saw: `Answered 200; the rest of its answer did not arrive${detail}, so the API is read for it.`,
        verdict: "right",
      });
    }
    return step({ ...base, saw: "Answered 200.", verdict: "right" });
  }
  if (event.ingestStatus === null) {
    // Acme did not record ingest's answer: its tick stopped first, or is
    // still sending. Attempts that arrived show ingest stored it; without
    // them nothing is known: it stays open, and once its deadline has
    // passed the checker forgets it (`Sender.ts`). It is never sent again,
    // and never wrong: neither is the service's doing.
    if (input.arrivals.length > 0) {
      return step({
        ...base,
        saw: "Acme did not record ingest's answer, but attempts of it arrived.",
        verdict: "right",
      });
    }
    return step({
      ...base,
      expectedBy: plus(event.sentAt, Duration.toSeconds(ingestWithin)),
      verdict: "open",
    });
  }
  if (event.ingestStatus === 0) {
    // Ingest did not answer at all: the connection ended first. It may
    // have stored it before the answer was lost, so attempts that arrived
    // say it did, and it is judged on them. With none by the time a first
    // attempt must have come, it never took the webhook: an outage, and
    // the service's.
    const why = (event.ingestError ?? "the connection failed").replace(
      /[.\s]+$/,
      "",
    );
    if (input.arrivals.length > 0) {
      return step({
        ...base,
        saw: `Ingest did not answer (${why}), but attempts of it arrived.`,
        verdict: "right",
      });
    }
    const givenUp = silentUntil(event);
    if (
      millis(input.now) < millis(givenUp) &&
      millis(input.now) < millis(event.deadline)
    ) {
      return step({
        ...base,
        saw: `No answer: ${why}.`,
        expectedBy: givenUp,
        verdict: "open",
      });
    }
    return step({
      ...base,
      saw: `No answer: ${why}; and nothing arrived.`,
      verdict: "wrong",
      finding: "ingest did not answer, and nothing arrived",
    });
  }
  // What ingest said with a refusal, when it said anything of its own.
  const said =
    event.ingestError === null ||
    event.ingestError === `answered ${event.ingestStatus}`
      ? null
      : event.ingestError.replace(/[.\s]+$/, "");
  return step({
    ...base,
    saw: `Answered ${event.ingestStatus}.`,
    verdict: "wrong",
    // What ingest said is kept with the finding, which a list shows.
    finding:
      said === null
        ? `ingest answered ${event.ingestStatus}`
        : `ingest answered ${event.ingestStatus}: ${said}`,
  });
};

const routedStep = (input: CheckInput): CanaryStep => {
  const { event } = input;
  const { plan } = event;
  const names = plan.destinations.map((destination) => destination.receiver);
  const expected =
    names.length === 1
      ? `One delivery, to ${listed(names)}.`
      : `One delivery to each of ${listed(names)}.`;
  const arrivedAt = [
    ...new Set(input.arrivals.map((arrival) => arrival.receiver)),
  ];
  const strangers = arrivedAt.filter((receiver) => !names.includes(receiver));
  const doubled = names.filter(
    (receiver) =>
      new Set(
        input.arrivals
          .filter(
            (arrival) =>
              arrival.receiver === receiver && arrival.deliveryId !== null,
          )
          .map((arrival) => arrival.deliveryId),
      ).size > 1,
  );
  const madeCount = event.deliveryIds?.length ?? null;
  const saw = `${madeCount === null ? "Ingest did not say which deliveries it made" : `Ingest made ${plural(madeCount, "delivery", "deliveries")}`}${
    arrivedAt.length > 0
      ? `; attempts arrived at ${listed(arrivedAt.filter((receiver) => names.includes(receiver)).concat(strangers))}`
      : ""
  }.`;
  const saidNames = input.said?.deliveries.map(
    (delivery) => delivery.destination,
  );
  const said =
    saidNames === undefined
      ? null
      : saidNames.length === 0
        ? "No deliveries."
        : `${plural(saidNames.length, "delivery", "deliveries")}: ${listed(saidNames)}.`;
  const finding =
    madeCount !== null && madeCount !== names.length
      ? `ingest made ${plural(madeCount, "delivery", "deliveries")}, not ${names.length}`
      : strangers.length > 0
        ? `a delivery arrived at ${listed(strangers)}, which its source is not connected to`
        : doubled.length > 0
          ? `more than one delivery arrived at ${listed(doubled)}`
          : saidNames !== undefined &&
              (saidNames.length !== names.length ||
                !names.every((receiver) => saidNames.includes(receiver)))
            ? `the service lists ${plural(saidNames.length, "delivery", "deliveries")}: ${listed(saidNames)}`
            : null;
  return step({
    name: "Routed",
    expected,
    saw,
    sawAt: event.sentAt,
    said,
    verdict: finding === null ? "right" : "wrong",
    finding,
  });
};

/** Turns what was expected, seen and said of an event into steps and a verdict. */
export const check = (input: CheckInput): CheckResult => {
  const { event } = input;
  const { plan } = event;
  const repeats = input.arrivals.reduce(
    (sum, arrival) => sum + arrival.repeats,
    0,
  );
  const firsts = input.arrivals
    .filter((arrival) => arrival.attempt === 1)
    .map((arrival) => millis(arrival.arrivedAt) - millis(event.sentAt));
  const firstAttemptMillis = firsts.length > 0 ? Math.min(...firsts) : null;

  const sent = sentStep(input);
  if (sent.verdict !== "right") {
    const answerBy = plus(event.sentAt, Duration.toSeconds(ingestWithin));
    if (sent.verdict === "open") {
      // Ingest gave no answer and nothing has arrived yet: looked at again
      // when a first attempt must have come, and judged then. Acme lost
      // ingest's answer and nothing arrived: never closed as wrong, past
      // the deadline too. Looked at again within a minute, and at the
      // deadline, when the checker may forget it.
      return {
        verdict: "open",
        finding: null,
        steps: [sent],
        wakeAt: earliest(
          [
            event.ingestStatus === 0
              ? silentUntil(event)
              : millis(answerBy) > millis(input.now)
                ? answerBy
                : plus(input.now, Duration.toSeconds(ingestWithin)),
            event.deadline,
          ].filter((moment) => millis(moment) > millis(input.now)),
        ),
        firstAttemptMillis,
        repeats,
        needsApi: false,
        needsReplay: null,
      };
    }
    return finish(input, [sent], {
      firstAttemptMillis,
      repeats,
      // Still waiting for an answer that was not recorded: once a minute.
      waits: [
        millis(answerBy) > millis(input.now)
          ? answerBy
          : plus(input.now, Duration.toSeconds(ingestWithin)),
      ],
      needsApi: false,
      needsReplay: null,
    });
  }

  const saidOf = (receiver: string) =>
    input.said?.deliveries.find(
      (delivery) => delivery.destination === receiver,
    );
  const steps: Array<CanaryStep> = [sent, routedStep(input)];
  const waits: Array<DateTime.Utc> = [];
  let needsApi = false;
  let needsReplay: string | null = null;

  for (const destination of plan.destinations) {
    const said = saidOf(destination.receiver);
    // The API's account counts once it was read after the last answer.
    const lastArrival = input.arrivals
      .filter((arrival) => arrival.receiver === destination.receiver)
      .reduce<number>(
        (latest, arrival) =>
          Math.max(
            latest,
            millis(arrival.arrivedAt) +
              Math.min(
                arrival.answeredDelaySeconds,
                destination.timeoutSeconds,
              ) *
                1000,
          ),
        0,
      );
    const saidFresh = input.said !== null && input.said.readAt > lastArrival;
    const saidSettled =
      saidFresh && said !== undefined && said.status !== "pending";
    const chain = chainOf(input, destination, said, saidSettled);
    steps.push(...chain.steps, intactStep(input, destination, chain.done));
    if (readsApi(event) || input.said !== null) {
      steps.push(settledStep(input, destination, chain, said, saidFresh));
    }
    waits.push(...chain.waits);
    needsApi ||=
      chain.apiDue ||
      (chain.done &&
        readsApi(event) &&
        !saidSettled &&
        // A pending the API says after an unobserved replay may be the
        // replay's: what it says is read once, not waited on, once it
        // lists every automatic attempt.
        !(
          chain.replayUnobserved &&
          saidFresh &&
          said !== undefined &&
          unlisted(said, chain.attempts) === null
        )) ||
      // A replayed attempt that failed: what the service says of it now,
      // so the Settled step can say whether it still calls it delivered.
      (chain.replayFailed && !saidFresh);
    needsReplay ??= chain.replayDue;
  }

  const wrong = steps.some((candidate) => candidate.verdict === "wrong");
  // Arrivals that look wrong are read back from the API, sampled or not.
  if (wrong && input.said === null) {
    needsApi = true;
  }
  return finish(input, steps, {
    firstAttemptMillis,
    repeats,
    waits,
    needsApi,
    needsReplay: wrong ? null : needsReplay,
  });
};

const finish = (
  input: CheckInput,
  steps: ReadonlyArray<CanaryStep>,
  rest: {
    readonly firstAttemptMillis: number | null;
    readonly repeats: number;
    readonly waits: ReadonlyArray<DateTime.Utc>;
    readonly needsApi: boolean;
    readonly needsReplay: string | null;
  },
): CheckResult => {
  const { now, event } = input;
  const pastDeadline = millis(now) >= millis(event.deadline);
  const closed = pastDeadline
    ? steps.map((candidate) =>
        candidate.verdict === "open"
          ? new CanaryStep({
              ...candidate,
              verdict: "wrong",
              finding: candidate.finding ?? "not seen by the deadline",
            })
          : candidate,
      )
    : steps;
  const firstWrong = closed.find((candidate) => candidate.verdict === "wrong");
  const verdict: CanaryVerdict =
    firstWrong !== undefined
      ? "wrong"
      : closed.every((candidate) => candidate.verdict === "right")
        ? "right"
        : "open";
  const finding =
    firstWrong === undefined
      ? null
      : `${firstWrong.name}${firstWrong.destination === null ? "" : ` (${firstWrong.destination})`}: ${firstWrong.finding ?? "wrong"}.`;
  const soon = DateTime.addDuration(now, Duration.minutes(1));
  const wakeAt =
    rest.needsApi || rest.needsReplay !== null
      ? now
      : earliest([
          ...rest.waits,
          event.deadline,
          ...(rest.waits.length === 0 ? [soon] : []),
        ]);
  return {
    verdict,
    finding,
    steps: closed,
    wakeAt,
    firstAttemptMillis: rest.firstAttemptMillis,
    repeats: rest.repeats,
    needsApi: rest.needsApi,
    needsReplay: rest.needsReplay,
  };
};
