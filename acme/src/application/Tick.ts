/**
 * One tick: what Acme does each minute, from the cron or `POST /tick`.
 * It sends nothing (only a run does, `Run.ts`): it checks what is due,
 * prunes a batch of old events, and tells Slack what changed
 * (`Telling.ts`).
 *
 * A tick with nothing open makes no fetch to the service: the checker
 * reads the API only for an event due a check, and the routing and where
 * to send are a run's business. It still writes when it last checked, so
 * the report shows a canary that is running.
 *
 * Every call the tick makes to the service is heard (`Heard.ts`), so the
 * telling can say whether each part of it could be reached. A tick that
 * made no call to a part says nothing of it: neither that it could be
 * reached nor that it could not. Telling comes last and never fails the
 * tick: a ledger that cannot answer it is logged, and what it would have
 * told is told by a later tick.
 */
import { Effect } from "effect";
import type { DateTime } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import * as Budget from "./Budget.ts";
import * as Checker from "./Checker.ts";
import * as Heard from "./Heard.ts";
import { Ledger } from "./Ledger.ts";
import { Settings } from "./Settings.ts";
import * as Telling from "./Telling.ts";

/** Events that came out right are kept this long; wrong ones longer. */
export const keepRightMinutes = 7 * 24 * 60;
export const keepWrongMinutes = 90 * 24 * 60;

/** The most events one tick prunes, of each verdict. */
const prunePerTick = 200;

export interface TickResult {
  readonly checked: number;
  readonly pruned: number;
  /** Fetches to the service the tick made. */
  readonly fetches: number;
  /** Posts Slack took. */
  readonly told: number;
}

/** The tick's work for the service: everything but the telling. */
const work = Effect.fn("Tick.work")(function* (now: DateTime.Utc) {
  const settings = yield* Settings;
  const ledger = yield* Ledger;

  const budget = yield* Budget.make(settings.fetchBudget);
  const checked = yield* Checker.run(now, budget);

  const minute = EventIds.minuteOf(now);
  const pruned = yield* ledger.prune({
    rightBefore: EventIds.before(minute - keepRightMinutes),
    wrongBefore: EventIds.before(minute - keepWrongMinutes),
    limit: prunePerTick,
  });

  return {
    checked,
    pruned,
    fetches: yield* budget.spent,
  };
});

export const run = Effect.fn("Tick.run")(function* (now: DateTime.Utc) {
  const heard = yield* Heard.make;
  // A tick whose work failed still keeps what it heard, as a run does
  // (`Run.ts`), and fails with its own error: a third 503 heard before a
  // prune failed is not lost to the next tick's 200.
  const done = yield* work(now).pipe(
    Effect.provideService(Heard.Hearing, heard),
    Effect.onError(() =>
      Effect.flatMap(heard.statuses, (statuses) => Telling.keep(now, statuses)),
    ),
  );
  const told = yield* Telling.tell(now, yield* heard.statuses).pipe(
    Effect.catch((error) =>
      Effect.logError("could not tell Slack what changed", error).pipe(
        Effect.as(0),
      ),
    ),
  );
  const result: TickResult = { ...done, told };
  return result;
});
