/**
 * The checker's part: each open event due a check is checked (`Check.ts`)
 * against what arrived, and, when the check asks for it and the budget
 * allows, against what the service's API says; a `replay` event is
 * replayed through the API once the service agrees it was delivered.
 *
 * An event is due a check when something arrived for it (the receiver
 * makes it due at once) or when the check said it could next change by
 * itself: a window closing, the deadline. So a tick reads only the events
 * that can have moved, however many are open.
 *
 * An event whose arrivals look wrong is read back from the API before it
 * is closed, whatever its plan says; if the budget is spent it waits for
 * the next tick, open, so its report says both sides.
 *
 * A check is saved only over the event as it was read (`Ledger.save`): an
 * attempt that arrived while it ran leaves the event open and due, to be
 * checked again with it. An event that came out right is opened again by
 * any attempt that arrives later, so an attempt the service should not
 * have made is still judged.
 *
 * A replay is asked for only by the check whose write to the ledger
 * claimed it (`Ledger.claimReplay`), so two checks at once replay an event
 * once. Only a 4xx is a refusal, and the finding. A replay that may have
 * reached the service and whose outcome is not known (no answer, any other
 * status that is not a 2xx, which does not say none was made, or the tick
 * stopped) is never asked
 * for again, and is judged on what arrived (`Check.ts`, the Replay step).
 *
 * A `forged` event's request is read too (`GET .../requests/:id`): that
 * the service holds it is what the check asks of the API. It costs one
 * fetch more, once.
 *
 * An event kept with no answer from ingest recorded and nothing arrived
 * for it (`Sender.ts`) stays open until its deadline, so a slow attempt
 * still finds it. Then it is deleted here, with nothing to judge it on and
 * never as wrong, and the log says so. It is never sent again. One ingest
 * gave no answer to at all (status `0`) is not: it is judged (`Check.ts`,
 * the Sent step), and wrong if nothing arrived for it.
 */
import { Clock, DateTime, Effect, Option } from "effect";
import * as Check from "../domain/Check.ts";
import { Said } from "../domain/Said.ts";
import type { Budget } from "./Budget.ts";
import { type Checked, Ledger, type StoredEvent } from "./Ledger.ts";
import { forgettable } from "./Sender.ts";
import { Service } from "./Service.ts";

/** The most events one tick checks. */
export const checksPerTick = 100;

const inputOf = (
  event: StoredEvent,
  requestId: string | null,
  arrivals: Check.CheckInput["arrivals"],
  said: Said | null,
  replay: {
    readonly at: DateTime.Utc | null;
    readonly claimedAt: DateTime.Utc | null;
    readonly error: string | null;
  },
  now: DateTime.Utc,
): Check.CheckInput => ({
  event: {
    sentAt: event.sentAt,
    deadline: event.deadline,
    plan: event.plan,
    ingestStatus: event.ingestStatus,
    ingestError: event.ingestError,
    ingestAnswer: event.ingestAnswer,
    requestId,
    deliveryIds: event.deliveryIds,
    replayedAt: replay.at,
    replayClaimedAt: replay.claimedAt,
    replayError: replay.error,
  },
  arrivals,
  said,
  now,
});

/** Checks what is due by `now`, within the budget. Says how many were checked. */
export const run = Effect.fn("Checker.run")(function* (
  now: DateTime.Utc,
  budget: Budget,
) {
  const ledger = yield* Ledger;
  const service = yield* Service;
  const due = yield* ledger.due(now, checksPerTick);
  if (due.length === 0) {
    yield* ledger.beat("checked", now);
    return 0;
  }
  const arrivals = yield* ledger.arrivals(due.map((event) => event.id));

  const checkOne = Effect.fn("Checker.checkOne")(function* (
    event: StoredEvent,
  ) {
    const mine = arrivals.get(event.id) ?? [];
    if (
      event.ingestStatus === null &&
      mine.length === 0 &&
      forgettable(event, now)
    ) {
      return { _tag: "Forget" as const, event };
    }
    // Ingest's answer may not have been recorded (the tick stopped first);
    // then the request is the one its attempts name.
    const requestId =
      event.requestId ??
      mine.find((arrival) => arrival.requestId !== null)?.requestId ??
      null;
    let said = event.said;
    let replay = {
      at: event.replayedAt,
      claimedAt: event.replayClaimedAt,
      error: event.replayError,
    };
    // The revision the check is saved over: the one it read, or the one
    // its claim of the replay made.
    let revision = event.revision;
    const inputNow = () => inputOf(event, requestId, mine, said, replay, now);
    let result = Check.check(inputNow());
    let unread = false;

    if (result.needsApi && requestId !== null) {
      if (yield* budget.take) {
        // When the read starts: what arrived before it, it can account for.
        const readAt = yield* Clock.currentTimeMillis;
        const forged = event.plan.signed === "forged";
        const read = yield* Effect.all([
          service.deliveries(requestId),
          forged
            ? Effect.flatMap(budget.take, (paid) =>
                paid
                  ? Effect.map(service.request(requestId), Option.some)
                  : Effect.succeed(Option.none()),
              )
            : Effect.succeed(Option.none()),
        ]).pipe(
          Effect.map(
            ([deliveries, request]) =>
              new Said({
                readAt,
                deliveries,
                ...(Option.isSome(request) ? { request: request.value } : {}),
              }),
          ),
          Effect.tapError((error) =>
            Effect.logWarning("could not read the API", error),
          ),
          Effect.option,
        );
        if (Option.isSome(read)) {
          said = read.value;
        } else {
          unread = true;
        }
      } else {
        unread = true;
      }
      result = Check.check(inputNow());
    }

    // Paid for before the claim, so a claim won is always asked for; one
    // lost to another check costs a fetch that is not made.
    if (result.needsReplay !== null && (yield* budget.take)) {
      const claimedAt = yield* DateTime.now;
      const claim = yield* ledger.claimReplay({
        id: event.id,
        sentAt: event.sentAt,
        revision: event.revision,
        at: claimedAt,
      });
      if (Option.isSome(claim)) {
        revision = claim.value;
        replay = { ...replay, claimedAt };
        // The replayed attempt's window opens when the replay is asked for.
        const dispatchedAt = yield* DateTime.now;
        const replayed = yield* service
          .replay(result.needsReplay)
          .pipe(Effect.result);
        if (replayed._tag === "Success") {
          replay = { ...replay, at: dispatchedAt };
        } else if (
          replayed.failure.status !== null &&
          replayed.failure.status >= 400 &&
          replayed.failure.status <= 499
        ) {
          // A refusal it gave: the finding.
          replay = { ...replay, error: replayed.failure.message };
        } else {
          // It may have reached the service: no answer, a 5xx (the API
          // answers 503 when its call to the environment was lost, which
          // may have committed it) or any other status that is not a
          // refusal does not say none was made. Never asked for again, and
          // judged on what arrives.
          yield* Effect.logWarning(
            "a replay went unanswered or was answered neither 2xx nor 4xx; whether it was made is not known, so it is not asked for again",
            replayed.failure,
          );
        }
      }
      // Claimed by another check: that one asks for it. This check, read
      // before the claim, is not saved over it.
      result = Check.check(inputNow());
    }

    const pastDeadline =
      DateTime.toEpochMillis(now) >= DateTime.toEpochMillis(event.deadline);
    // Wrong by its arrivals, and the API not yet read: say so next tick,
    // with both sides, unless the deadline is long gone.
    const hold =
      result.verdict === "wrong" && unread && said === null && !pastDeadline;
    const checked: Checked = {
      id: event.id,
      sentAt: event.sentAt,
      revision,
      verdict: hold ? "open" : result.verdict,
      finding: hold ? null : result.finding,
      steps: result.steps,
      checkedAt: now,
      nextCheckAt: hold ? now : result.wakeAt,
      said,
      replayedAt: replay.at,
      replayError: replay.error,
      firstAttemptMillis: result.firstAttemptMillis,
      repeats: result.repeats,
    };
    return { _tag: "Save" as const, checked };
  });

  const outcomes = yield* Effect.forEach(due, checkOne, { concurrency: 6 });
  for (const outcome of outcomes) {
    if (outcome._tag === "Forget") {
      // Not a verdict, so the report never shows it: the log does.
      yield* Effect.logWarning(
        "forgetting an event kept with no answer from ingest recorded: nothing arrived for it by its deadline, so whether ingest ever had it is not known",
        { eventId: outcome.event.id, keptAt: outcome.event.sentAt },
      );
    }
  }
  yield* ledger.save(
    outcomes.flatMap((outcome) =>
      outcome._tag === "Save" ? [outcome.checked] : [],
    ),
  );
  yield* ledger.forget(
    outcomes.flatMap((outcome) =>
      outcome._tag === "Forget"
        ? [{ id: outcome.event.id, sentAt: outcome.event.sentAt }]
        : [],
    ),
  );
  yield* ledger.beat("checked", now);
  return outcomes.length;
});
