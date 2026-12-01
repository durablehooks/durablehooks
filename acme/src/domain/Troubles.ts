/**
 * When a scenario's events coming out wrong is worth saying in Slack, and
 * when its being right again is (`Telling.ts` says them).
 *
 * A verdict of `wrong` is for good, and each event's is told once: the
 * tick that claims it in the ledger tells it. But an outage of the service
 * makes every event of the minute wrong, minute after minute, and a line in
 * Slack for each minute would bury the first. So a scenario is in trouble
 * from its first wrong event until it has recovered, and in that time its
 * wrong events are said only when they say something new:
 *
 * - the first wrong events of a scenario not in trouble, with their
 *   findings;
 * - later ones whose finding has not been said in this trouble (numbers
 *   aside, so "145 s late" and "152 s late" are one finding).
 *
 * The rest are counted, and the count is said when it is over. A trouble
 * says at most `findingsKept` findings: past that, a finding new to it is
 * counted too, never said, so what is kept of a trouble is always all it
 * has said.
 *
 * A message lists at most `limit` scenarios with something to say, in
 * name order (`Telling.ts` lowers it until the message fits in Slack); the
 * events of the others are left untold, for the next tick, so what is
 * kept as told is exactly what the message said or counted.
 *
 * It is over when no event of it has come out wrong for
 * `recoveredAfterMinutes`, and an event of it sent since the last one did
 * has come out right: an hour with nothing wrong could be an hour with
 * nothing checked. A scenario no longer sent never recovers, and is never
 * said to.
 */
import { DateTime } from "effect";

/** How long a scenario must go without a wrong event to have recovered. */
export const recoveredAfterMinutes = 60;

/** The most findings a trouble says; past them, new ones are counted. */
export const findingsKept = 20;

/** The most findings of a scenario one message lists. */
export const findingsListed = 3;

/** How a scenario stands, as kept between ticks. */
export interface Trouble {
  /** In trouble: it has come out wrong and not yet recovered. */
  readonly wrong: boolean;
  /** When this trouble was first told. */
  readonly since: DateTime.Utc | null;
  /** When a wrong event of it was last told. */
  readonly lastWrongAt: DateTime.Utc | null;
  /** Wrong events told in this trouble, said or only counted. */
  readonly wrongs: number;
  /** The findings said in this trouble, as `findingKey` keeps them. */
  readonly findings: ReadonlyArray<string>;
}

export const clear: Trouble = {
  wrong: false,
  since: null,
  lastWrongAt: null,
  wrongs: 0,
  findings: [],
};

/** An event that came out wrong, as it is told. */
export interface WrongEvent {
  readonly id: string;
  readonly scenario: string;
  readonly finding: string | null;
  readonly sentAt: DateTime.Utc;
}

/** A finding as it is compared with those said: its numbers aside. */
export const findingKey = (finding: string): string =>
  finding.replace(/\d+/g, "#");

/** A finding, as a wrong event without one is said. */
const findingOf = (event: WrongEvent): string =>
  event.finding ?? "wrong, with no finding kept";

/** One scenario's part of a message: its wrong events this tick, said. */
export interface WrongScenario {
  readonly scenario: string;
  /** What its events should do: the scenario's own sentence. */
  readonly expects: string;
  /** Its wrong events told this tick. */
  readonly count: number;
  /** Whether this tick put it in trouble. */
  readonly first: boolean;
  /** The findings said, each once, with how many of the events had it. */
  readonly findings: ReadonlyArray<{
    readonly finding: string;
    readonly count: number;
  }>;
  /** Findings new this tick, said as a number: past `findingsListed`. */
  readonly moreFindings: number;
}

export interface WrongTelling {
  /** The events told: said or counted. The rest wait for a later tick. */
  readonly told: ReadonlyArray<string>;
  /** What to say, if anything: `null` when nothing is new. */
  readonly say: {
    readonly _tag: "Wrong";
    readonly at: DateTime.Utc;
    readonly scenarios: ReadonlyArray<WrongScenario>;
    /** The earliest and latest of their events' sending. */
    readonly sentFrom: DateTime.Utc;
    readonly sentUntil: DateTime.Utc;
    /** Wrong events this tick of scenarios already in trouble, nothing new said. */
    readonly alsoCounted: number;
  } | null;
  /** Each scenario's state after this tick, for every scenario it told. */
  readonly next: ReadonlyMap<string, Trouble>;
}

/**
 * What to say of the wrong events a tick found untold, given each
 * scenario's state before it (missing is `clear`) and its sentence, saying
 * at most `limit` scenarios.
 */
export const tellWrong = (
  events: ReadonlyArray<WrongEvent>,
  troubles: ReadonlyMap<string, Trouble>,
  expectsOf: (scenario: string) => string,
  now: DateTime.Utc,
  limit = Number.POSITIVE_INFINITY,
): WrongTelling => {
  const byScenario = new Map<string, Array<WrongEvent>>();
  for (const event of events) {
    const list = byScenario.get(event.scenario) ?? [];
    list.push(event);
    byScenario.set(event.scenario, list);
  }
  const next = new Map<string, Trouble>();
  const told: Array<string> = [];
  const said: Array<WrongScenario> = [];
  const saidEvents: Array<WrongEvent> = [];
  let alsoCounted = 0;
  for (const [scenario, wrong] of [...byScenario].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const before = troubles.get(scenario) ?? clear;
    const first = !before.wrong;
    const known = new Set(first ? [] : before.findings);
    // Each finding new to this trouble, by its key, with an example and
    // how many had it, in the order they were first seen, while the
    // trouble has room to keep it; past that, it is only counted.
    const room = Math.max(0, findingsKept - known.size);
    const fresh = new Map<string, { finding: string; count: number }>();
    for (const event of wrong) {
      const finding = findingOf(event);
      const key = findingKey(finding);
      if (known.has(key)) {
        continue;
      }
      const seen = fresh.get(key);
      if (seen === undefined && fresh.size >= room) {
        continue;
      }
      fresh.set(key, { finding, count: (seen?.count ?? 0) + 1 });
    }
    const findings = [...fresh.values()].sort((a, b) => b.count - a.count);
    const saying = first || findings.length > 0;
    if (saying && said.length >= limit) {
      // No room in this message: told by a later tick.
      continue;
    }
    told.push(...wrong.map((event) => event.id));
    next.set(scenario, {
      wrong: true,
      since: first ? now : before.since,
      lastWrongAt: now,
      wrongs: (first ? 0 : before.wrongs) + wrong.length,
      findings: [...known, ...fresh.keys()],
    });
    if (saying) {
      said.push({
        scenario,
        expects: expectsOf(scenario),
        count: wrong.length,
        first,
        findings: findings.slice(0, findingsListed),
        moreFindings: Math.max(0, findings.length - findingsListed),
      });
      saidEvents.push(...wrong);
    } else {
      alsoCounted += wrong.length;
    }
  }
  if (said.length === 0) {
    return { told, say: null, next };
  }
  const sent = saidEvents.map((event) => DateTime.toEpochMillis(event.sentAt));
  return {
    told,
    say: {
      _tag: "Wrong",
      at: now,
      scenarios: said,
      sentFrom: DateTime.makeUnsafe(Math.min(...sent)),
      sentUntil: DateTime.makeUnsafe(Math.max(...sent)),
      alsoCounted,
    },
    next,
  };
};

/**
 * Since when a scenario must have an event come out right to have
 * recovered at `now`, or `null` if it cannot have yet: it is in trouble,
 * and nothing of it has been told wrong for `recoveredAfterMinutes`.
 */
export const quietSince = (
  trouble: Trouble,
  now: DateTime.Utc,
): DateTime.Utc | null => {
  if (!trouble.wrong || trouble.lastWrongAt === null) {
    return null;
  }
  const quiet =
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(trouble.lastWrongAt);
  return quiet >= recoveredAfterMinutes * 60_000 ? trouble.lastWrongAt : null;
};

/** One scenario that has recovered, as it is said. */
export interface Recovered {
  readonly scenario: string;
  /** When its trouble was first told. */
  readonly since: DateTime.Utc | null;
  readonly lastWrongAt: DateTime.Utc | null;
  readonly wrongs: number;
}

/** What a recovered scenario is said as, and its state after. */
export const recovered = (
  scenario: string,
  trouble: Trouble,
): { readonly say: Recovered; readonly next: Trouble } => ({
  say: {
    scenario,
    since: trouble.since,
    lastWrongAt: trouble.lastWrongAt,
    wrongs: trouble.wrongs,
  },
  next: clear,
});
