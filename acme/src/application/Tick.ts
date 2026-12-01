/**
 * One tick: what Acme does each minute, from the cron or `POST /tick`.
 * It sends nothing (only a run does, `Run.ts`): it checks what is due and
 * prunes a batch of old events.
 *
 * A tick with nothing open makes no fetch to the service: the checker
 * reads the API only for an event due a check, and the routing and where
 * to send are a run's business. It still writes when it last checked, so
 * the report shows a canary that is running.
 */
import { Effect } from "effect";
import type { DateTime } from "effect";
import * as EventIds from "../domain/EventIds.ts";
import * as Budget from "./Budget.ts";
import * as Checker from "./Checker.ts";
import { Ledger } from "./Ledger.ts";
import { Settings } from "./Settings.ts";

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
}

export const run = Effect.fn("Tick.run")(function* (now: DateTime.Utc) {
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

  const result: TickResult = {
    checked,
    pruned,
    fetches: yield* budget.spent,
  };
  return result;
});
