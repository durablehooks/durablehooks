/**
 * How one of Acme's receivers answers an attempt, and the plan it answers
 * by.
 *
 * A receiver keeps no table of its own: it reads the plan stored with the
 * event the attempt is for, and answers what the plan says for that
 * attempt's number (and, for an outage, the time). The plan is written when
 * the event is sent, from its scenario, and the expectation is derived from
 * the same plan, so what a receiver does and what the checker expects of
 * the service can never disagree.
 */
import { DateTime, Schema } from "effect";

/** One answer: a status, given after waiting this long. */
export class Answer extends Schema.Class<Answer>("acme/Answer")({
  status: Schema.Int,
  /** How long the receiver waits before answering, in whole seconds. */
  delaySeconds: Schema.Int,
}) {}

/** The status alone, at once. */
export const at = (status: number): Answer =>
  new Answer({ status, delaySeconds: 0 });

/** A delivery is made when the destination answers with a 2xx status. */
export const isSuccess = (status: number): boolean =>
  status >= 200 && status < 300;

/**
 * Attempt `n` is answered `answers[n - 1]`, and every attempt after the
 * list `then`.
 */
export class Fixed extends Schema.TaggedClass<Fixed>()("Fixed", {
  answers: Schema.Array(Answer),
  then: Answer,
}) {}

/**
 * A daily outage: every attempt that arrives inside the window is answered
 * `during`, any other `otherwise`, whatever its number.
 */
export class Outage extends Schema.TaggedClass<Outage>()("Outage", {
  /** Minutes after midnight, UTC, that the window opens. */
  startMinuteOfDay: Schema.Int,
  minutes: Schema.Int,
  during: Answer,
  otherwise: Answer,
}) {}

export const AnswerPlan = Schema.Union([Fixed, Outage]);
export type AnswerPlan = typeof AnswerPlan.Type;

const dayMillis = 86_400_000;

/** Whether a moment falls inside an outage's daily window. */
export const inOutage = (outage: Outage, moment: DateTime.Utc): boolean => {
  const ofDay = DateTime.toEpochMillis(moment) % dayMillis;
  const start = outage.startMinuteOfDay * 60_000;
  const end = start + outage.minutes * 60_000;
  return ofDay >= start && ofDay < end;
};

/** What a receiver answers attempt `attempt`, arriving at `moment`. */
export const answerFor = (
  plan: AnswerPlan,
  attempt: number,
  moment: DateTime.Utc,
): Answer => {
  switch (plan._tag) {
    case "Fixed":
      return plan.answers[attempt - 1] ?? plan.then;
    case "Outage":
      return inOutage(plan, moment) ? plan.during : plan.otherwise;
  }
};

/** The answer as a phrase: `answered 500`, `answered 200 after 5 s`. */
export const phrase = (answer: {
  readonly status: number;
  readonly delaySeconds: number;
}): string =>
  answer.delaySeconds > 0
    ? `answered ${answer.status} after ${answer.delaySeconds} s`
    : `answered ${answer.status}`;

/** What a plan says of every attempt, as a phrase. */
export const planPhrase = (plan: AnswerPlan, attempt: number): string => {
  switch (plan._tag) {
    case "Fixed":
      return phrase(plan.answers[attempt - 1] ?? plan.then);
    case "Outage":
      return `${phrase(plan.during)} during the outage, ${phrase(plan.otherwise)} outside it`;
  }
};
