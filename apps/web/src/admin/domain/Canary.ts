/**
 * What the Canary screens say about the canary's report, as pure
 * functions of it, so each sentence is tested apart from the screens: the
 * verdict line, whether the canary itself has gone quiet, when it was last
 * run, how an hour of a scenario is marked and read out, what an empty list
 * means, and what a run sent.
 *
 * The canary sends only when someone runs it, and checks what it sent
 * every minute on its own. So an old `lastSentAt` is a canary nobody has
 * run, which is nothing wrong; an old `lastCheckedAt` is one that may have
 * stopped.
 *
 * The canary writes what was expected and what went wrong in its own
 * sentences; these only count, date and name what it reports.
 */
import type {
  CanaryHour,
  CanaryReport,
  CanaryTarget,
  CanaryVerdict,
} from "@durablehooks/api/Canary";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration, Schema } from "effect";
import * as Format from "#lib/format";
import type { CanaryListVerdict } from "../routes.ts";

/**
 * How long the canary may go without checking before its report is
 * doubted. It checks every minute, whether or not anything is open, so
 * five is several missed in a row.
 */
export const quietLimit = Duration.minutes(5);

/**
 * Whether a moment the canary reports is too long ago to trust the
 * report: more than `quietLimit` before `now`, or never.
 */
export const isQuiet = (now: DateTime.Utc, at: DateTime.Utc | null): boolean =>
  at === null ||
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(at) >
    Duration.toMillis(quietLimit);

/**
 * Whether the canary may have stopped: it has not checked lately. When it
 * last sent says nothing of this: it sends only when it is run, so a long
 * while without sending is a canary nobody has run.
 */
export const mayHaveStopped = (
  now: DateTime.Utc,
  report: Pick<CanaryReport, "lastCheckedAt">,
): boolean => isQuiet(now, report.lastCheckedAt);

/** When the canary was last run, from when it last sent: "Last run 40s ago". */
export const lastRun = (now: DateTime.Utc, at: DateTime.Utc | null): string =>
  at === null ? "Nobody has run it yet" : `Last run ${Format.ago(now, at)}`;

/** How many scenarios have any event wrong, of how many. */
export const scenariosWrong = (
  report: Pick<CanaryReport, "scenarios">,
): { readonly wrong: number; readonly of: number } => ({
  wrong: report.scenarios.filter((scenario) => scenario.wrong > 0).length,
  of: report.scenarios.length,
});

/**
 * "All 8 scenarios right", "1 of 8 scenarios wrong", "6 of 8 scenarios
 * right, 1 not yet checked, 1 not run".
 *
 * A scenario is called right only when an event of it has come out right
 * in the window. One whose events are all still open has shown nothing
 * yet, and "no wrong" is not "right"; one nobody ran in the window sent
 * nothing at all, which is not wrong either, since the canary sends only
 * when it is run. Each is counted apart, so the line never claims more
 * than was checked.
 */
export const verdictLine = (
  report: Pick<CanaryReport, "scenarios">,
): string => {
  const { wrong, of } = scenariosWrong(report);
  const scenarios = of === 1 ? "scenario" : "scenarios";
  if (of === 0) return "No scenarios yet";
  if (wrong > 0) return `${wrong} of ${of} ${scenarios} wrong`;
  const notRun = report.scenarios.filter(
    (scenario) => scenario.sent === 0,
  ).length;
  const unchecked = report.scenarios.filter(
    (scenario) => scenario.sent > 0 && scenario.right === 0,
  ).length;
  if (notRun === of) return "Nothing run in the last 24 hours";
  if (notRun + unchecked === of) return "Nothing checked yet";
  if (notRun + unchecked > 0) {
    const apart = [
      unchecked > 0 && `${unchecked} not yet checked`,
      notRun > 0 && `${notRun} not run`,
    ].filter((part) => part !== false);
    return `${of - notRun - unchecked} of ${of} ${scenarios} right, ${apart.join(", ")}`;
  }
  return of === 1 ? "The one scenario is right" : `All ${of} scenarios right`;
};

/** When something last happened, as a phrase: "40s ago", "never". */
export const when = (now: DateTime.Utc, at: DateTime.Utc | null): string =>
  at === null ? "never" : Format.ago(now, at);

/**
 * How an hour of a scenario is marked: `wrong` if any event in it is,
 * `empty` if nothing was sent in it (nobody ran it then, which is not
 * wrong), and otherwise `quiet`, however many are still open.
 */
export const hourTone = (hour: CanaryHour): "quiet" | "marked" | "empty" =>
  hour.wrong > 0 ? "marked" : hour.sent === 0 ? "empty" : "quiet";

/** "11:00 to 12:00 UTC: 60 sent, 58 right, 1 open, 1 wrong". */
export const hourLabel = (hour: CanaryHour): string => {
  const until = DateTime.add(hour.from, { hours: 1 });
  const span = `${Format.hour(hour.from)} to ${Format.hour(until)} UTC`;
  return hour.sent === 0
    ? `${span}: nothing sent`
    : `${span}: ${Format.count(hour.sent)} sent, ${Format.count(hour.right)} right, ${Format.count(hour.open)} open, ${Format.count(hour.wrong)} wrong`;
};

const isEnvironmentId = Schema.is(EnvironmentId);

/**
 * The environment the canary sends to, when what it was told is one: the
 * report keeps it as text, so a wrong one shows as it is.
 */
export const environmentOf = (target: CanaryTarget): EnvironmentId | null =>
  isEnvironmentId(target.environmentId) ? target.environmentId : null;

/** What the list's verdict asks the canary for: nothing for `all`. */
export const verdictQuery = (
  verdict: CanaryListVerdict | undefined,
): CanaryVerdict | undefined =>
  verdict === "all" ? undefined : (verdict ?? "wrong");

/** The verdicts the list is narrowed by, in the order they are offered. */
export const listVerdicts: ReadonlyArray<{
  readonly verdict: CanaryListVerdict;
  readonly label: string;
}> = [
  { verdict: "wrong", label: "Wrong" },
  { verdict: "open", label: "Open" },
  { verdict: "right", label: "Right" },
  { verdict: "all", label: "All" },
];

/** What an empty list of events says, from what narrowed it. */
export const emptyEvents = (search: {
  readonly scenario?: string | undefined;
  readonly verdict?: CanaryListVerdict | undefined;
  readonly before?: string | undefined;
}): { readonly title: string; readonly text: string } => {
  if (search.before !== undefined) {
    return {
      title: "Nothing older",
      text: "These are the oldest events the canary keeps.",
    };
  }
  const of =
    search.scenario === undefined ? "" : ` of the scenario ${search.scenario}`;
  switch (search.verdict ?? "wrong") {
    case "wrong":
      return {
        title: "Nothing is wrong.",
        text: `No event${of} the canary keeps came out wrong.`,
      };
    case "open":
      return {
        title: "Nothing is open.",
        text: `No event${of} is still being checked.`,
      };
    case "right":
      return {
        title: "Nothing came out right.",
        text: `No event${of} the canary keeps has been checked right yet.`,
      };
    case "all":
      return {
        title: "No events.",
        text:
          search.scenario === undefined
            ? "The canary keeps no event. It sends only when it is run: run it above."
            : `The canary keeps no event of the scenario ${search.scenario}. It sends only when it is run: send one above.`,
      };
  }
};

/**
 * When a step must happen, as moments of the day in UTC: "12:00:30 to
 * 12:01:15", "by 12:00:05", "from 12:02:33". `null` when it has no window.
 */
export const stepWindow = (step: {
  readonly expectedFrom: DateTime.Utc | null;
  readonly expectedBy: DateTime.Utc | null;
}): string | null => {
  const { expectedFrom: from, expectedBy: by } = step;
  if (from !== null && by !== null) {
    return `${Format.clock(from)} to ${Format.clock(by)} UTC`;
  }
  if (by !== null) return `by ${Format.clock(by)} UTC`;
  if (from !== null) return `from ${Format.clock(from)} UTC`;
  return null;
};

/** What a run sent, in a few words: "Sent 1 event", "Sent 8 events". */
export const sentLine = (events: number): string =>
  `Sent ${Format.count(events)} ${events === 1 ? "event" : "events"}`;
