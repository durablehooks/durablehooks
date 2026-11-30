/**
 * One tick: what Acme does each minute, from the cron or `POST /tick`.
 *
 * In order: make sure the routing the scenarios need is in force; send
 * what is due; check what is due; prune a batch of old events. Sending
 * comes before checking in the budget of fetches, but leaves the checker
 * a share, so a tick that has much to send still reads the API.
 *
 * A tick that could not send (its ledger failing midway, or no signing
 * secret to sign with) still checks and prunes, with what sending spent taken from the budget, and says why it
 * could not send in `sendFailed`: the cron logs it as an error, and
 * `POST /tick` answers 503 with the whole result. Sending that keeps
 * failing never stops the checking.
 */
import { Effect, Option } from "effect";
import type { DateTime } from "effect";
import * as Schedule from "../domain/Schedule.ts";
import * as EventIds from "../domain/EventIds.ts";
import * as Budget from "./Budget.ts";
import * as Checker from "./Checker.ts";
import { Ledger } from "./Ledger.ts";
import * as Sender from "./Sender.ts";
import { Settings } from "./Settings.ts";
import { type RoutingState, Target } from "./Target.ts";

/** Events that came out right are kept this long; wrong ones longer. */
export const keepRightMinutes = 7 * 24 * 60;
export const keepWrongMinutes = 90 * 24 * 60;

/** The most events one tick prunes, of each verdict. */
const prunePerTick = 200;

/** The share of the budget kept for the checker. */
const checkerShare = 0.25;

export interface TickResult {
  readonly routing: RoutingState;
  readonly sent: number;
  /** Why sending stopped, if it did; `null` when it did not. */
  readonly sendFailed: string | null;
  readonly checked: number;
  readonly pruned: number;
  /** Fetches to the service the tick made. */
  readonly fetches: number;
}

export const run = Effect.fn("Tick.run")(function* (now: DateTime.Utc) {
  const settings = yield* Settings;
  const target = yield* Target;
  const ledger = yield* Ledger;

  const budget = yield* Budget.make(settings.fetchBudget);
  const reserved = Math.floor(settings.fetchBudget * checkerShare);
  const sending = yield* Budget.make(
    Math.max(0, settings.fetchBudget - reserved),
  );

  const routing = yield* target.routing(sending);
  let sent = 0;
  let sendFailed: string | null = null;
  if (routing !== "unknown") {
    const base = yield* target.base(sending);
    if (Option.isSome(base)) {
      const outcome = yield* Sender.send(now, base.value, sending).pipe(
        Effect.result,
      );
      if (outcome._tag === "Success") {
        sent = outcome.success;
      } else {
        sendFailed = `${outcome.failure.operation}: ${outcome.failure.message}`;
        yield* Effect.logError("could not send", outcome.failure);
      }
    }
  }
  // What sending did not spend, the checker may.
  const spentSending = yield* sending.spent;
  for (let index = 0; index < spentSending; index++) {
    yield* budget.take;
  }
  const checked = yield* Checker.run(now, budget);

  const minute = Schedule.minuteOf(now);
  const pruned = yield* ledger.prune({
    rightBefore: EventIds.before(minute - keepRightMinutes),
    wrongBefore: EventIds.before(minute - keepWrongMinutes),
    limit: prunePerTick,
  });

  const result: TickResult = {
    routing,
    sent,
    sendFailed,
    checked,
    pruned,
    fetches: yield* budget.spent,
  };
  return result;
});
