/**
 * The provider's part: sends the events due, signed as a provider signs,
 * and records what each was promised and how ingest answered.
 *
 * What is due comes from the minute (`Schedule.ts`), and an event is named
 * by its minute and place (`EventIds.ts`), so a second tick in the same
 * minute sends nothing twice. Events of the last few minutes not yet sent
 * (a tick that ran out of budget, a missed cron) are sent first; older ones
 * are let go, and the report shows the gap through `lastSentAt`.
 *
 * Each event is kept in the ledger, with its plan, before it is sent: its
 * first attempt can reach a receiver before ingest has answered Acme.
 */
import { type DateTime, Effect, Redacted } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import { deadlineOf, type Plan } from "../domain/Plan.ts";
import { planOf } from "../domain/Scenario.ts";
import * as Schedule from "../domain/Schedule.ts";
import * as Webhook from "../domain/Webhook.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import type { Budget } from "./Budget.ts";
import { Ledger, type NewEvent, type Sending } from "./Ledger.ts";
import { type Ingested, Service } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** How many minutes back a tick still sends what was due and not sent. */
export const catchUpMinutes = 2;

/** Cloudflare allows an invocation six outgoing connections at once. */
const concurrency = 6;

/** Whether ingest's answer says to send again: not stored, or no answer. */
const sendAgain = (ingested: Ingested) =>
  ingested.status === 0 || ingested.status === 503;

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
  const sent = yield* ledger.existing(due.map((item) => item.id));
  // Each event's send is paid for before it is kept, so none is kept
  // that will not be sent.
  const todo: Array<(typeof due)[number]> = [];
  for (const item of due) {
    if (!sent.has(item.id)) {
      if (!(yield* budget.take)) {
        break;
      }
      todo.push(item);
    }
  }
  if (todo.length === 0) {
    return 0;
  }

  const secret = Redacted.value(settings.signingSecret);
  if (secret === "") {
    // The stack binds it (`acme.run.ts`). Without it nothing Acme sent
    // could be told from a stranger's, so nothing is sent.
    return yield* Effect.die(
      new Error(
        "Acme has no signing secret: the stack did not bind one. Nothing was sent.",
      ),
    );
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
      return { event, webhook, url: `${base}/${item.scenario.source}` };
    }),
  );

  yield* ledger.insert(prepared.map((item) => item.event));

  const sends = yield* Effect.forEach(
    prepared,
    ({ event, webhook, url }) =>
      Effect.gen(function* () {
        let ingested = yield* service.send(url, webhook);
        // A provider sends again what was not stored, and so does Acme, once.
        if (sendAgain(ingested) && (yield* budget.take)) {
          ingested = yield* service.send(url, webhook);
        }
        const sending: Sending = {
          id: event.id,
          ingestStatus: ingested.status,
          ingestError: ingested.error,
          requestId: ingested.requestId,
          deliveryIds: ingested.deliveryIds,
        };
        return sending;
      }),
    { concurrency },
  );
  yield* ledger.recordSends(sends);
  yield* ledger.beat("sent", now);
  return sends.length;
});
