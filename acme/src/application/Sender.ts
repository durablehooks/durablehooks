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
 * both send one. Ingest does not deduplicate, so an event sent twice would
 * be two requests.
 *
 * A tick can stop between keeping an event and recording ingest's answer
 * (the ledger failing, the invocation ending). Such an event is never
 * blamed on the service:
 *
 * - if attempts of it arrived, it was sent: the check judges it on them
 *   (`Check.ts`, the Sent step);
 * - if nothing arrived and it is still due by the catch-up window, once its
 *   tick is surely over (`abandonedMillis`), it is claimed by this tick and
 *   sent, as an event of this tick, with this tick's moment, deadline and
 *   plan, so its attempts are judged from when they could have started;
 * - if nothing arrived and it has left the window, there is nothing to
 *   judge it on, and the checker deletes it (`forgettable`).
 *
 * A tick starts no send later than `startWithinMillis` after its moment,
 * and forgets what it kept and did not start, so a tick's sends are over
 * long before another tick may take its events.
 */
import { Clock, DateTime, Effect, Redacted, Schema } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import { deadlineOf, type Plan } from "../domain/Plan.ts";
import { planOf } from "../domain/Scenario.ts";
import * as Schedule from "../domain/Schedule.ts";
import * as Webhook from "../domain/Webhook.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import {
  Ledger,
  type NewEvent,
  type Reservation,
  type Sending,
} from "./Ledger.ts";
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
 * How old an event kept with no answer recorded must be before another
 * tick may send it: its own tick's sends are over (each is bounded by the
 * service adapter's 20 seconds), and an attempt of it, had it been sent
 * and stored, would have arrived.
 */
export const abandonedMillis = 90_000;

/** Whether an event kept at `sentAt`, with no answer and no arrival, may be sent by a tick at `now`. */
export const abandoned = (sentAt: DateTime.Utc, now: DateTime.Utc): boolean =>
  millisOf(now) - millisOf(sentAt) >= abandonedMillis;

/**
 * Whether such an event can no longer be sent by any tick: kept so long
 * ago that its minute has left every tick's catch-up window.
 */
export const forgettable = (sentAt: DateTime.Utc, now: DateTime.Utc): boolean =>
  Schedule.minuteOf(sentAt) < Schedule.minuteOf(now) - catchUpMinutes &&
  abandoned(sentAt, now);

/**
 * Whether ingest's answer says to send again: it refused to store it, for
 * now. Not when nothing answered: it may have stored it before the answer
 * was lost, and ingest does not deduplicate.
 */
const sendAgain = (ingested: Ingested) => ingested.status === 503;

/** Sends what is due by `now`, within the budget. Says how many were sent. */
export const send = Effect.fn("Sender.send")(function* (
  now: DateTime.Utc,
  base: string,
  budget: Budget,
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
    Schedule.dueIn(at, scenarios, settings.volume).map((item) => ({
      ...item,
      id: EventIds.make(at, item.scenario.name, item.n),
    })),
  );
  if (due.length === 0) {
    return 0;
  }
  const kept = yield* ledger.existing(due.map((item) => item.id));
  // An event kept already is another tick's, unless that tick never
  // recorded sending it and is surely over: then it may be this one's.
  const claimable = (reservation: Reservation) =>
    !reservation.answered &&
    !reservation.arrived &&
    abandoned(reservation.sentAt, now);
  // Only as many are kept as the budget can pay to send.
  let left = yield* budget.left;
  const todo: Array<(typeof due)[number]> = [];
  for (const item of due) {
    const reservation = kept.get(item.id);
    if (reservation === undefined || claimable(reservation)) {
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
      const webhook = yield* Webhook.build({
        kind,
        provider: item.scenario.provider,
        eventId: item.id,
        scenario: item.scenario.name,
        sentAt: now,
        secret,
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
      return {
        event,
        webhook,
        url: `${base}/${item.scenario.source}`,
        reservedAt: kept.get(item.id)?.sentAt ?? null,
      };
    }),
  );

  // The writes decide: what another tick kept or claimed first is not
  // this tick's to send.
  const inserted = yield* ledger.insert(
    prepared.flatMap((item) => (item.reservedAt === null ? [item.event] : [])),
  );
  const claimed = yield* ledger.reclaim(
    prepared.flatMap((item) =>
      item.reservedAt === null
        ? []
        : [{ event: item.event, reservedAt: item.reservedAt }],
    ),
  );
  const mine = prepared.filter(
    (item) => inserted.has(item.event.id) || claimed.has(item.event.id),
  );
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
  // and a later tick sends them as new if they are still due.
  const unstarted = outcomes.flatMap((outcome) =>
    outcome.sent
      ? []
      : [{ id: outcome.event.id, sentAt: outcome.event.sentAt }],
  );
  yield* ledger.recordSends(sends);
  yield* ledger.forget(unstarted);
  if (sends.length > 0) {
    yield* ledger.beat("sent", now);
  }
  return sends.length;
});
