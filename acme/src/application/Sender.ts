/**
 * The provider's part: sends one event of each scenario a run asked for,
 * signed as a provider signs, and records what each was promised and how
 * ingest answered.
 *
 * Each event is named when it is sent, by the minute and a random suffix
 * (`EventIds.ts`), and kept in the ledger, with its plan, before it is
 * sent: its first attempt can reach a receiver before ingest has answered
 * Acme. Only what this run's write kept is sent.
 *
 * Ingest does not deduplicate, so an event submitted twice would be two
 * requests. Acme never submits an event a second time on its own account:
 * the one send again is inside a single submission, after a 503, when
 * ingest said it stored nothing. A run can stop between submitting an
 * event and recording ingest's answer (the ledger failing, the invocation
 * ending), and then nothing later can know whether ingest has it. Such an
 * event is never sent again, and never blamed on the service:
 *
 * - if attempts of it arrived, it was sent: the check judges it on them
 *   (`Check.ts`, the Sent step), from when it was kept;
 * - until its deadline it stays open, so a slow first attempt still finds
 *   its event;
 * - if nothing arrived by its deadline, there is nothing to judge it on,
 *   and the checker deletes it (`forgettable`).
 *
 * An event this run kept and certainly never began to submit (the
 * `startWithinMillis` after its moment had passed, or the budget ran out,
 * before the call to ingest) is deleted at once, and the run says it was
 * not sent.
 *
 * A scenario whose source the service verifies (`signed`) is signed with
 * its source's own secret; a `forged` one has its body changed after it is
 * signed. Whether such a scenario may be sent at all (`Readiness`) is the
 * run's to decide, before it asks for anything here.
 */
import type { CanaryEventId } from "@durablehooks/api/Canary";
import { Clock, DateTime, Effect, Redacted, Schema } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import { deadlineOf, type Plan } from "../domain/Plan.ts";
import { planOf, type Scenario } from "../domain/Scenario.ts";
import * as Signing from "../domain/Signing.ts";
import * as Webhook from "../domain/Webhook.ts";
import type { Budget } from "./Budget.ts";
import { Ledger, type NewEvent, type Sending } from "./Ledger.ts";
import { type Ingested, Service } from "./Service.ts";
import { Settings } from "./Settings.ts";

/** Sending could not start: Acme is not set up to send. */
export class SendingError extends Schema.TaggedError<SendingError>()(
  "SendingError",
  { operation: Schema.String, message: Schema.String },
) {}

/** Cloudflare allows an invocation six outgoing connections at once. */
const concurrency = 6;

const millisOf = DateTime.toEpochMillis;

/**
 * A run starts no send, first or again, later than this after its moment:
 * the event's windows are measured from it.
 */
export const startWithinMillis = 30_000;

/**
 * Whether an event kept with no answer recorded and nothing arrived can be
 * deleted at `now`: its deadline has passed, so a slow attempt has had all
 * the time the service is given. Deleting it cannot lead to its being sent
 * again: nothing sends an event but the run that named it, and no name is
 * ever made twice.
 */
export const forgettable = (
  event: { readonly deadline: DateTime.Utc },
  now: DateTime.Utc,
): boolean => millisOf(now) >= millisOf(event.deadline);

/** An event a run named: sent, or not. */
export interface Named {
  readonly id: CanaryEventId;
  readonly scenario: string;
}

/** What a run sent, and the scenarios it did not send an event of. */
export interface Sent {
  readonly sent: ReadonlyArray<Named>;
  readonly unsent: ReadonlyArray<string>;
}

/**
 * Whether ingest's answer says to send again: it refused to store it, for
 * now. Not when nothing answered: it may have stored it before the answer
 * was lost, and ingest does not deduplicate.
 */
const sendAgain = (ingested: Ingested) => ingested.status === 503;

/**
 * Sends one event of each of `scenarios` at `now`, within the budget, in
 * the order given.
 */
export const send = Effect.fn("Sender.send")(function* (
  now: DateTime.Utc,
  base: string,
  scenarios: ReadonlyArray<Scenario>,
  budget: Budget,
) {
  const ledger = yield* Ledger;
  const service = yield* Service;
  const settings = yield* Settings;

  const secret = Redacted.value(settings.signingSecret);
  if (secret === "") {
    // The stack binds it (`acme.run.ts`). Without it nothing Acme sent
    // could be told from a stranger's, so nothing is sent, before anything
    // is kept.
    return yield* new SendingError({
      operation: "Sender.send",
      message:
        "Acme has no signing secret: the stack did not bind one. Nothing was sent.",
    });
  }
  // Only as many are named and kept as the budget can pay to send.
  const affordable = scenarios.slice(0, yield* budget.left);
  const minute = EventIds.minuteOf(now);
  const prepared = yield* Effect.forEach(affordable, (scenario) =>
    Effect.gen(function* () {
      const id = EventIds.make(minute, scenario.name, yield* EventIds.suffix);
      const kind = scenario.body(minute);
      const { signed } = scenario;
      const webhook = yield* Webhook.build({
        kind,
        provider: scenario.provider,
        eventId: id,
        scenario: scenario.name,
        sentAt: now,
        secret,
        ...(signed === undefined
          ? {}
          : {
              providerSecret: yield* Signing.sourceSecret(
                secret,
                scenario.source,
              ),
              forged: signed === "forged",
            }),
      });
      const plan: Plan = planOf(scenario, {
        body: kind,
        bodyHash: yield* Webhook.hashOf(webhook.body),
        waits: settings.retryWaits,
        readApi: true,
      });
      const event: NewEvent = {
        id,
        scenario: scenario.name,
        sentAt: now,
        deadline: deadlineOf(plan, now),
        plan,
      };
      return { event, webhook, url: `${base}/${scenario.source}` };
    }),
  );

  // Only what this write kept is this run's to send: a name is never
  // drawn twice, but if one were, the event kept first keeps it.
  const inserted = yield* ledger.insert(prepared.map((item) => item.event));
  const startedAt = millisOf(now);
  const inTime = Effect.map(
    Clock.currentTimeMillis,
    (current) => current - startedAt <= startWithinMillis,
  );
  const outcomes = yield* Effect.forEach(
    prepared,
    ({ event, webhook, url }) =>
      Effect.gen(function* () {
        if (!inserted.has(event.id)) {
          return { sent: false as const, kept: false, event };
        }
        // Paid for when it starts: a send that never starts costs nothing.
        // Nothing before `service.send` reaches ingest, so an event turned
        // away here was certainly never submitted.
        if (!(yield* inTime) || !(yield* budget.take)) {
          return { sent: false as const, kept: true, event };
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
        return { sent: true as const, sending, event };
      }),
    { concurrency },
  );
  const sends = outcomes.flatMap((outcome) =>
    outcome.sent ? [outcome.sending] : [],
  );
  // Kept and never started: nothing of them reached ingest, so they go.
  // They go even if the answers to the others cannot be recorded, which
  // leaves those kept unanswered, to be judged on what arrives or
  // forgotten.
  const unstarted = outcomes.flatMap((outcome) =>
    !outcome.sent && outcome.kept
      ? [{ id: outcome.event.id, sentAt: outcome.event.sentAt }]
      : [],
  );
  const recorded = yield* Effect.exit(ledger.recordSends(sends));
  yield* ledger.forget(unstarted);
  yield* recorded;
  if (sends.length > 0) {
    yield* ledger.beat("sent", now);
  }
  const result: Sent = {
    sent: outcomes.flatMap((outcome) =>
      outcome.sent
        ? [{ id: outcome.event.id, scenario: outcome.event.scenario }]
        : [],
    ),
    unsent: [
      ...outcomes.flatMap((outcome) =>
        outcome.sent ? [] : [outcome.event.scenario],
      ),
      ...scenarios.slice(affordable.length).map((scenario) => scenario.name),
    ],
  };
  return result;
});
