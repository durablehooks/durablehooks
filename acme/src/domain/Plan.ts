/**
 * An event's plan: everything that was promised about it when it was sent,
 * stored with it.
 *
 * It is written from the event's scenario at the moment of sending, with
 * the retry waits in force then, and never changes. The receivers answer by
 * it and the checker judges by it, so a scenario changed later, or a
 * different retry setting, never rewrites what an old event was promised.
 *
 * It holds no clock times, only durations from when the event was sent:
 * the windows are worked out by the check (`Check.ts`) from the moments
 * things actually happened.
 */
import { DateTime, Duration, Schema } from "effect";
import {
  type Answer,
  AnswerPlan,
  answerFor,
  isSuccess,
  type Outage,
} from "./Answer.ts";
import { maxJitter } from "./RetryWaits.ts";

/** How a provider signs: Stripe's `Stripe-Signature`, GitHub's `X-Hub-Signature-256`. */
export const Provider = Schema.Literals(["stripe", "github"]);
export type Provider = typeof Provider.Type;

/**
 * How a scenario's source is verified by the service, as Stripe's, in
 * `enforce` mode: `verified`, sent signed with the source's secret, and
 * each attempt checked for a Stripe signature made fresh and for the
 * service's own; `forged`, signed and then altered, so it must be held.
 */
export const Signed = Schema.Literals(["verified", "forged"]);
export type Signed = typeof Signed.Type;

/** What the body is: a small JSON event, about 512 KB of JSON, or bytes. */
export const BodyKind = Schema.Literals(["json", "large", "binary"]);
export type BodyKind = typeof BodyKind.Type;

/**
 * How much room the service is given, in seconds. "A lost message costs
 * 30 seconds" (the service's known gaps), so an attempt may be that late
 * and more for the queue; a retry is sent by the sweep when its wait is
 * over, which has the same room.
 */
export class Limits extends Schema.Class<Limits>("acme/Limits")({
  /** After the event was sent, or replayed, its first attempt arrives within this. */
  firstWithinSeconds: Schema.Int,
  /** A retry arrives within its wait, the wait's jitter and this. */
  slackSeconds: Schema.Int,
  /** A retry arriving this much before its wait is over is still on time: the two clocks are not one. */
  earlySeconds: Schema.Int,
  /** After the last attempt, the service's API says how it settled within this. */
  settleSeconds: Schema.Int,
  /**
   * How long an attempt that is overdue is still waited for, so that one
   * arriving late is said to be late, and by how much, rather than missing.
   */
  graceSeconds: Schema.Int,
}) {}

export const defaultLimits = new Limits({
  firstWithinSeconds: 45,
  slackSeconds: 45,
  earlySeconds: 1,
  settleSeconds: 180,
  graceSeconds: 600,
});

/** One receiver an event must be delivered to, and how it answers. */
export class PlannedDestination extends Schema.Class<PlannedDestination>(
  "acme/PlannedDestination",
)({
  /** The receiver's name, which is also the destination's name in routing. */
  receiver: Schema.String,
  /** The destination's `timeoutSeconds` in routing. */
  timeoutSeconds: Schema.Int,
  answers: AnswerPlan,
}) {}

export class Plan extends Schema.Class<Plan>("acme/Plan")({
  scenario: Schema.String,
  /** The scenario's sentence, as it was when the event was sent. */
  expects: Schema.String,
  source: Schema.String,
  provider: Provider,
  body: BodyKind,
  /** SHA-256 of the body sent, in hex. */
  bodyHash: Schema.String,
  /** Headers of the sender's that must arrive, by name. */
  ownHeaders: Schema.Array(Schema.String),
  /** A header the sender set that describes the hop, and must not arrive. */
  hopHeader: Schema.String,
  destinations: Schema.Array(PlannedDestination),
  /** The retry waits in force when it was sent, in seconds. */
  waits: Schema.Array(Schema.Int),
  /** Once delivered, Acme replays it through the API, once. */
  replay: Schema.Boolean,
  /**
   * The service's API is read for it: for every event sent now, and kept
   * for those sent when only a sample of `steady` events was read.
   */
  readApi: Schema.Boolean,
  limits: Limits,
  /**
   * Its source verifies (`Signed`). Absent for every scenario whose source
   * does not, and on every plan written before any did.
   */
  signed: Schema.optionalKey(Signed),
}) {}

/** The plan as it is stored: JSON text. */
export const PlanFromJson = Schema.fromJsonString(Plan);

/**
 * Whether an answer makes the attempt a success to the service: a 2xx,
 * given before the destination's timeout.
 */
export const succeeds = (answer: Answer, timeoutSeconds: number): boolean =>
  isSuccess(answer.status) && answer.delaySeconds < timeoutSeconds;

/**
 * The most attempts the service makes at a destination by itself: up to
 * the first that is sure to succeed, and never more than the schedule has.
 * An outage's answers depend on when the attempts land, so it may need
 * all of them.
 */
export const mostAttempts = (
  plan: Plan,
  destination: PlannedDestination,
): number => {
  const scheduled = plan.waits.length + 1;
  const answers = destination.answers;
  if (answers._tag === "Outage") {
    return scheduled;
  }
  for (let attempt = 1; attempt <= scheduled; attempt++) {
    const answer = answers.answers[attempt - 1] ?? answers.then;
    if (succeeds(answer, destination.timeoutSeconds)) {
      return attempt;
    }
  }
  return scheduled;
};

/** The longest an attempt can keep the service waiting for its answer. */
const heldSeconds = (
  destination: PlannedDestination,
  attempt: number,
): number => {
  const answers = destination.answers;
  const answer: Answer =
    answers._tag === "Outage"
      ? longest(answers)
      : answerFor(answers, attempt, DateTime.makeUnsafe(0));
  return Math.min(answer.delaySeconds, destination.timeoutSeconds);
};

const longest = (outage: Outage): Answer =>
  outage.during.delaySeconds > outage.otherwise.delaySeconds
    ? outage.during
    : outage.otherwise;

/**
 * When the event's checks close whatever has happened: the slowest the
 * service may be at every step of its slowest destination, then time to
 * replay it and to read how it settled. One minute more for each wait on
 * the checker, which runs once a minute.
 */
export const deadlineOf = (plan: Plan, sentAt: DateTime.Utc): DateTime.Utc => {
  const { limits } = plan;
  const tick = 60;
  const longestChain = Math.max(
    0,
    ...plan.destinations.map((destination) => {
      const attempts = mostAttempts(plan, destination);
      let seconds = limits.firstWithinSeconds;
      for (let attempt = 1; attempt < attempts; attempt++) {
        const wait = plan.waits[attempt - 1] ?? 0;
        seconds +=
          heldSeconds(destination, attempt) +
          Math.ceil(wait * (1 + maxJitter)) +
          limits.slackSeconds;
      }
      return seconds + heldSeconds(destination, attempts);
    }),
  );
  const replay = plan.replay ? 2 * tick + limits.firstWithinSeconds : 0;
  return DateTime.addDuration(
    sentAt,
    Duration.seconds(
      longestChain + replay + limits.settleSeconds + limits.graceSeconds + tick,
    ),
  );
};
