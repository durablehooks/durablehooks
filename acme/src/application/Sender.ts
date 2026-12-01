/**
 * The provider's part: sends the events due, signed as a provider signs,
 * and records what each was promised and how ingest answered.
 *
 * What is due comes from the minute (`Schedule.ts`), and an event is named
 * by its minute and place (`EventIds.ts`). Events of the last few minutes
 * not yet sent (a tick that ran out of budget, a missed cron) are sent
 * first; older ones are let go, and the report shows the gap through
 * `lastSentAt`.
 *
 * Each event is kept in the ledger, with its plan, before it is sent: its
 * first attempt can reach a receiver before ingest has answered Acme. The
 * keeping is also what decides who sends it: a tick sends only the events
 * its own write kept, so the cron and a `POST /tick` running at once never
 * both send one.
 *
 * Ingest does not deduplicate, so an event submitted twice would be two
 * requests. Acme never submits an event a second time on its own account:
 * the one send again is inside a single submission, after a 503, when
 * ingest said it stored nothing. A tick can stop between submitting an
 * event and recording ingest's answer (the ledger failing, the invocation
 * ending), and then no later tick can know whether ingest has it. Such an
 * event is never sent again, and never blamed on the service:
 *
 * - if attempts of it arrived, it was sent: the check judges it on them
 *   (`Check.ts`, the Sent step), from when it was kept;
 * - until its deadline it stays open, so a slow first attempt still finds
 *   its event;
 * - if nothing arrived by its deadline, there is nothing to judge it on,
 *   and the checker deletes it (`forgettable`).
 *
 * Only an event this tick kept and certainly never began to submit (the
 * `startWithinMillis` after its moment had passed, or the budget ran out,
 * before the call to ingest) is deleted by the tick at once, so a later
 * tick's catch-up may keep and send it as new.
 *
 * A scenario whose source the service verifies (`signed`) is sent only
 * while that is set up (`Readiness`), and is signed with its source's own
 * secret; a `forged` one has its body changed after it is signed. Its
 * events are left out before anything is kept, so a minute in which it
 * could not be set up leaves nothing to judge.
 */
import { Clock, DateTime, Effect, Redacted, Schema } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import { deadlineOf, type Plan } from "../domain/Plan.ts";
import type { Readiness } from "../domain/Readiness.ts";
import { planOf } from "../domain/Scenario.ts";
import * as Schedule from "../domain/Schedule.ts";
import * as Signing from "../domain/Signing.ts";
import * as Webhook from "../domain/Webhook.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import { Ledger, type NewEvent, type Sending } from "./Ledger.ts";
import { type Ingested, Service } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** Sending could not start: Acme is not set up to send. */
export class SendingError extends Schema.TaggedError<SendingError>()(
  "SendingError",
  { operation: Schema.String, message: Schema.String },
) {}

/** How many minutes back a tick still sends what was due and not sent. */
export const catchUpMinutes = 2;

/** Cloudflare allows an invocation six outgoing connections at once. */
const concurrency = 6;

const millisOf = DateTime.toEpochMillis;

/** A tick starts no send, first or again, later than this after its moment. */
export const startWithinMillis = 30_000;

/**
 * Whether an event kept with no answer recorded and nothing arrived can be
 * deleted at `now`: its deadline has passed, so a slow attempt has had all
 * the time the service is given, and its minute has left every tick's catch-up window, so
 * no tick will keep it again and send it a second time.
 */
export const forgettable = (
  event: { readonly sentAt: DateTime.Utc; readonly deadline: DateTime.Utc },
  now: DateTime.Utc,
): boolean =>
  millisOf(now) >= millisOf(event.deadline) &&
  Schedule.minuteOf(event.sentAt) < Schedule.minuteOf(now) - catchUpMinutes;

/**
 * Whether ingest's answer says to send again: it refused to store it, for
 * now. Not when nothing answered: it may have stored it before the answer
 * was lost, and ingest does not deduplicate.
 */
const sendAgain = (ingested: Ingested) => ingested.status === 503;

/**
 * Sends what is due by `now`, within the budget: the scenarios whose
 * sources verify only when `readiness` says they can be. Says how many
 * were sent.
 */
export const send = Effect.fn("Sender.send")(function* (
  now: DateTime.Utc,
  base: string,
  budget: Budget,
  readiness: Readiness,
) {
  const ledger = yield* Ledger;
  const service = yield* Service;
  const settings = yield* Settings;
  const scenarios = yield* Scenarios;

  const minute = Schedule.minuteOf(now);
  const due = Array.from(
    { length: catchUpMinutes + 1 },
    (_, back) => minute - catchUpMinutes + back,
  ).flatMap((at) =>
    Schedule.dueIn(at, scenarios, settings.volume)
      // Worked out with every scenario, so each keeps its minutes.
      .filter(
        (item) =>
          item.scenario.signed === undefined || readiness._tag === "Ready",
      )
      .map((item) => ({
        ...item,
        id: EventIds.make(at, item.scenario.name, item.n),
      })),
  );
  if (due.length === 0) {
    return 0;
  }
  // An event kept already is another tick's, whatever became of it: it is
  // never sent again.
  const kept = yield* ledger.existing(due.map((item) => item.id));
  // Only as many are kept as the budget can pay to send.
  let left = yield* budget.left;
  const todo: Array<(typeof due)[number]> = [];
  for (const item of due) {
    if (!kept.has(item.id)) {
      if (left === 0) {
        break;
      }
      left--;
      todo.push(item);
    }
  }
  if (todo.length === 0) {
    return 0;
  }

  const secret = Redacted.value(settings.signingSecret);
  if (secret === "") {
    // The stack binds it (`acme.run.ts`). Without it nothing Acme sent
    // could be told from a stranger's, so nothing is sent, before anything
    // is kept; the tick still checks.
    return yield* new SendingError({
      operation: "Sender.send",
      message:
        "Acme has no signing secret: the stack did not bind one. Nothing was sent.",
    });
  }
  const prepared = yield* Effect.forEach(todo, (item) =>
    Effect.gen(function* () {
      const kind = item.scenario.body(item.index);
      const { signed } = item.scenario;
      const webhook = yield* Webhook.build({
        kind,
        provider: item.scenario.provider,
        eventId: item.id,
        scenario: item.scenario.name,
        sentAt: now,
        secret,
        ...(signed === undefined
          ? {}
          : {
              providerSecret: yield* Signing.sourceSecret(
                secret,
                item.scenario.source,
              ),
              forged: signed === "forged",
            }),
      });
      const plan: Plan = planOf(item.scenario, {
        body: kind,
        bodyHash: yield* Webhook.hashOf(webhook.body),
        waits: settings.retryWaits,
        readApi:
          !item.scenario.sampled ||
          item.index % Math.max(1, settings.steadySample) === 0,
      });
      const event: NewEvent = {
        id: item.id,
        scenario: item.scenario.name,
        sentAt: now,
        deadline: deadlineOf(plan, now),
        plan,
      };
      return { event, webhook, url: `${base}/${item.scenario.source}` };
    }),
  );

  // The write decides: what another tick kept first is not this tick's to
  // send.
  const inserted = yield* ledger.insert(prepared.map((item) => item.event));
  const mine = prepared.filter((item) => inserted.has(item.event.id));
  const startedAt = millisOf(now);
  const inTime = Effect.map(
    Clock.currentTimeMillis,
    (current) => current - startedAt <= startWithinMillis,
  );
  const outcomes = yield* Effect.forEach(
    mine,
    ({ event, webhook, url }) =>
      Effect.gen(function* () {
        // Paid for when it starts: a send that never starts costs nothing.
        // Nothing before `service.send` reaches ingest, so an event turned
        // away here was certainly never submitted.
        if (!(yield* inTime) || !(yield* budget.take)) {
          return { sent: false as const, event };
        }
        let ingested = yield* service.send(url, webhook);
        // A provider sends again what was not stored, and so does Acme, once.
        if (sendAgain(ingested) && (yield* inTime) && (yield* budget.take)) {
          ingested = yield* service.send(url, webhook);
        }
        const sending: Sending = {
          id: event.id,
          sentAt: event.sentAt,
          ingestStatus: ingested.status,
          ingestError: ingested.error,
          ingestAnswer: ingested.answer,
          requestId: ingested.requestId,
          deliveryIds: ingested.deliveryIds,
        };
        return { sent: true as const, sending };
      }),
    { concurrency },
  );
  const sends = outcomes.flatMap((outcome) =>
    outcome.sent ? [outcome.sending] : [],
  );
  // Kept and never started: nothing of them reached ingest, so they go,
  // and a later tick sends them as new if they are still due. They go even
  // if the answers to the others cannot be recorded, which leaves those
  // kept unanswered, to be judged on what arrives or forgotten.
  const unstarted = outcomes.flatMap((outcome) =>
    outcome.sent
      ? []
      : [{ id: outcome.event.id, sentAt: outcome.event.sentAt }],
  );
  const recorded = yield* Effect.exit(ledger.recordSends(sends));
  yield* ledger.forget(unstarted);
  yield* recorded;
  if (sends.length > 0) {
    yield* ledger.beat("sent", now);
  }
  return sends.length;
});
