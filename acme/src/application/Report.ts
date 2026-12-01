/**
 * What Acme says of itself, in the canary contract's words
 * (`@durablehooks/api/Canary`): the report over the last 24 hours, a page
 * of events, and one event with every step of its check.
 *
 * An open event is checked again as it is shown, from what the ledger
 * holds, so it shows what has arrived since the last tick; a closed one is
 * shown as it was closed.
 */
import {
  CanaryEvent,
  type CanaryEventId,
  CanaryEventPage,
  CanaryHour,
  CanaryReport,
  CanaryScenario,
  CanaryTarget,
  type CanaryVerdict,
} from "@durablehooks/api/Canary";
import { DateTime, Effect, Option } from "effect";
import * as Check from "../domain/Check.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import { Ledger } from "./Ledger.ts";
import { Settings } from "./Settings.ts";

const hourMillis = 3_600_000;
/** The hours a report covers: 23 whole ones and the one under way. */
const windowHours = 24;

const empty = () => ({ sent: 0, right: 0, open: 0, wrong: 0 });

const add = (
  counts: { sent: number; right: number; open: number; wrong: number },
  verdict: CanaryVerdict,
  count: number,
) => {
  counts.sent += count;
  counts[verdict] += count;
};

/**
 * How every scenario stands over the last 24 hours by the clock: from the
 * start of the hour 23 before the one under way, to `now`. The window
 * starts on the hour so that it is exactly 24 `hours`, each whole but the
 * last, and the counts are the sum of what the hours show.
 */
export const report = Effect.fn("Report.report")(function* (now: DateTime.Utc) {
  const ledger = yield* Ledger;
  const settings = yield* Settings;
  const scenarios = yield* Scenarios;
  const thisHour =
    Math.floor(DateTime.toEpochMillis(now) / hourMillis) * hourMillis;
  const firstHour = thisHour - (windowHours - 1) * hourMillis;
  const from = DateTime.makeUnsafe(firstHour);
  const [window, heartbeat] = yield* Effect.all([
    ledger.window(from, now),
    ledger.heartbeat,
  ]);

  const hourStarts = Array.from(
    { length: windowHours },
    (_, index) => firstHour + index * hourMillis,
  );

  // A scenario the last run asking for it did not send says why, before
  // what it expects.
  const known = scenarios.map((scenario) => {
    const note = heartbeat.notes.get(scenario.name);
    return {
      name: scenario.name,
      expects:
        note === undefined ? scenario.expects : `${note} ${scenario.expects}`,
    };
  });
  // A scenario no longer sent still has events in the window.
  for (const count of window.counts) {
    if (!known.some((scenario) => scenario.name === count.scenario)) {
      known.push({ name: count.scenario, expects: "No longer sent." });
    }
  }

  const total = empty();
  let repeats = 0;
  const rows = known.map((scenario) => {
    const counts = empty();
    const hours = new Map(hourStarts.map((start) => [start, empty()]));
    for (const count of window.counts) {
      if (count.scenario !== scenario.name) {
        continue;
      }
      add(counts, count.verdict, count.count);
      add(total, count.verdict, count.count);
      repeats += count.repeats;
      const hour = hours.get(DateTime.toEpochMillis(count.hour));
      if (hour !== undefined) {
        add(hour, count.verdict, count.count);
      }
    }
    return new CanaryScenario({
      name: scenario.name,
      expects: scenario.expects,
      ...counts,
      hours: hourStarts.map(
        (start) =>
          new CanaryHour({
            from: DateTime.makeUnsafe(start),
            ...(hours.get(start) ?? empty()),
          }),
      ),
    });
  });

  return new CanaryReport({
    generatedAt: now,
    target: new CanaryTarget({
      api: settings.apiUrl.replace(/\/+$/, ""),
      environmentId: settings.environmentId,
    }),
    from,
    until: now,
    lastSentAt: heartbeat.lastSentAt,
    lastCheckedAt: heartbeat.lastCheckedAt,
    ...total,
    firstAttemptMillis: window.firstAttemptMillis,
    repeats,
    scenarios: rows,
  });
});

/** A page of events, newest first. */
export const events = Effect.fn("Report.events")(function* (query: {
  readonly limit: number;
  readonly before: CanaryEventId | undefined;
  readonly scenario: string | undefined;
  readonly verdict: CanaryVerdict | undefined;
}) {
  const ledger = yield* Ledger;
  const page = yield* ledger.list(query);
  const last = page.events[page.events.length - 1];
  return new CanaryEventPage({
    events: page.events,
    next: page.more && last !== undefined ? last.id : null,
  });
});

/** One event with every step of its check, or none if Acme does not keep it. */
export const event = Effect.fn("Report.event")(function* (
  id: CanaryEventId,
  now: DateTime.Utc,
) {
  const ledger = yield* Ledger;
  const found = yield* ledger.find(id);
  if (Option.isNone(found)) {
    return Option.none<CanaryEvent>();
  }
  const stored = found.value;
  let steps = stored.steps ?? [];
  if (stored.verdict === "open") {
    const arrivals = yield* ledger.arrivals([id]);
    const result = Check.check({
      event: {
        sentAt: stored.sentAt,
        deadline: stored.deadline,
        plan: stored.plan,
        ingestStatus: stored.ingestStatus,
        ingestError: stored.ingestError,
        ingestAnswer: stored.ingestAnswer,
        requestId: stored.requestId,
        deliveryIds: stored.deliveryIds,
        replayedAt: stored.replayedAt,
        replayClaimedAt: stored.replayClaimedAt,
        replayError: stored.replayError,
      },
      arrivals: arrivals.get(id) ?? [],
      said: stored.said,
      now,
    });
    // Shown, not decided: only the checker closes an event, so it stays
    // open, with its steps as they stand now.
    steps = result.steps;
  }
  return Option.some(
    new CanaryEvent({
      id: stored.id,
      scenario: stored.scenario,
      expects: stored.plan.expects,
      sentAt: stored.sentAt,
      source: stored.plan.source,
      requestId: stored.requestId,
      deadline: stored.deadline,
      checkedAt: stored.checkedAt,
      verdict: stored.verdict,
      finding: stored.finding,
      steps,
    }),
  );
});
