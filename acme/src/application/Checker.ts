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
 * is closed, sampled or not; if the budget is spent it waits for the next
 * tick, open, so its report says both sides.
 */
import { DateTime, Effect, Option } from "effect";
import * as Check from "../domain/Check.ts";
import { Said } from "../domain/Said.ts";
import type { Budget } from "./Budget.ts";
import { type Checked, Ledger, type StoredEvent } from "./Ledger.ts";
import { Service } from "./Service.ts";

/** The most events one tick checks. */
export const checksPerTick = 100;

const inputOf = (
  event: StoredEvent,
  arrivals: Check.CheckInput["arrivals"],
  said: Said | null,
  replay: {
    readonly at: DateTime.Utc | null;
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
    requestId: event.requestId,
    deliveryIds: event.deliveryIds,
    replayedAt: replay.at,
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
    let said = event.said;
    let replay = { at: event.replayedAt, error: event.replayError };
    let result = Check.check(inputOf(event, mine, said, replay, now));
    let unread = false;

    if (result.needsApi && event.requestId !== null) {
      if (yield* budget.take) {
        const read = yield* service.deliveries(event.requestId).pipe(
          Effect.map(
            (deliveries) =>
              new Said({ readAt: DateTime.toEpochMillis(now), deliveries }),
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
      result = Check.check(inputOf(event, mine, said, replay, now));
    }

    if (result.needsReplay !== null && (yield* budget.take)) {
      const replayed = yield* service
        .replay(result.needsReplay)
        .pipe(Effect.result);
      replay =
        replayed._tag === "Success"
          ? { at: now, error: null }
          : // A refusal the service could still change its mind about is
            // tried again on the next tick; one it gave is the finding.
            replayed.failure.status === null || replayed.failure.status >= 500
            ? replay
            : { at: null, error: replayed.failure.message };
      result = Check.check(inputOf(event, mine, said, replay, now));
    }

    const pastDeadline =
      DateTime.toEpochMillis(now) >= DateTime.toEpochMillis(event.deadline);
    // Wrong by its arrivals, and the API not yet read: say so next tick,
    // with both sides, unless the deadline is long gone.
    const hold =
      result.verdict === "wrong" && unread && said === null && !pastDeadline;
    const checked: Checked = {
      id: event.id,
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
    return checked;
  });

  const checked = yield* Effect.forEach(due, checkOne, { concurrency: 6 });
  yield* ledger.save(checked);
  yield* ledger.beat("checked", now);
  return checked.length;
});
