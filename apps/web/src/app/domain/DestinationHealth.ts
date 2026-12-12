/**
 * How a destination stands, as the Overview says it: the rule that puts a
 * banner at the top of the screen, a word in the Destinations table, and
 * the facts both say. Retrying is not healthy: a destination that
 * answers every attempt with a 503 has deliveries waiting on it long before
 * any of them runs out of retries and counts as failed.
 *
 * The rule, read off what the activity says of each destination
 * (`DestinationActivity`), first match wins:
 *
 * - **Failing**: deliveries to it are retrying now (pending, with attempts
 *   behind them), and its last attempt did not succeed (or is not known).
 *   It is down now, and what waits on it grows.
 * - **Failed**: deliveries to it that failed in the window are failed
 *   still (`failedNow`): they ran out of retries (or, sent by a machine,
 *   had their one attempt), and nobody has replayed them since, or a
 *   replay failed again. They are lost until someone replays them, whether
 *   or not it answers again. Others may still be retrying, its last
 *   attempt having succeeded: its banner says those too. One replayed and
 *   delivered is history, in the chart, and needs nobody. When what is
 *   failed still is not known (more failed now than the activity counts,
 *   `failedReadCap`), any failure in the window stands as Failed, since
 *   it may need a person; but its words say what the window saw fail,
 *   never a count of what is failed now or of what was replayed.
 * - **Retrying**: deliveries to it are retrying, and its last attempt
 *   succeeded: it answers again, and they will go on their next attempt.
 * - **Unknown**: more deliveries are pending than the activity read
 *   (`retryingMore`), none of this destination's among those read is
 *   retrying, and its last attempt did not succeed (or is not known), so
 *   whether any of its deliveries waits to be tried again cannot be said.
 *   Short of that read, a destination counted nothing retrying would read
 *   Healthy or Idle with its last answer a 503.
 * - **Healthy**: something was delivered to it in the window, and nothing
 *   failed or waits.
 * - **Idle**: nothing to it in the window, and nothing waits.
 *
 * Its last attempt is the latest one made to it, whichever delivery it was
 * of: one that comes back says so as soon as any delivery to it is tried
 * again.
 *
 * Failing and Failed need a person: they are the banners, Failing first.
 * Unknown is said in the tables, with the last answer beside it.
 * Pure, so every case is a row in a table of tests.
 */
import {
  accepted,
  type DestinationActivity,
  type LastAttempt,
} from "@durablehooks/delivery/application/Activity";
import { DateTime } from "effect";
import * as Format from "#lib/format";
import type { Tone } from "#ui/status";

export type State =
  "Failing" | "Failed" | "Retrying" | "Unknown" | "Healthy" | "Idle";

/**
 * Its deliveries failed now, of those the window saw fail: what a person
 * can replay. `null` when not known: the window's `failed` is history,
 * and counts one replayed and delivered since all the same, so it never
 * stands in for this count.
 */
export const failedNow = (
  destination: Pick<DestinationActivity, "stillFailed">,
): number | null => destination.stillFailed;

/**
 * Whether any of its deliveries may be failed now: some are, or, not
 * known, the window saw some fail. What decides Failed, and the
 * destructive dot beside a source.
 */
export const mayBeFailed = (
  destination: Pick<DestinationActivity, "failed" | "stillFailed">,
): boolean => (destination.stillFailed ?? destination.failed) > 0;

/**
 * How `destination` stands, by the rule above. `retryingMore` is the
 * activity's own: whether more were pending than it read to count what is
 * retrying.
 */
export const of = (
  destination: Pick<
    DestinationActivity,
    "delivered" | "failed" | "stillFailed" | "retrying" | "lastAttempt"
  >,
  retryingMore = false,
): State => {
  const last = destination.lastAttempt;
  const lastFailed = last === null || !accepted(last);
  if (destination.retrying > 0 && lastFailed) {
    return "Failing";
  }
  if (mayBeFailed(destination)) return "Failed";
  if (destination.retrying > 0) return "Retrying";
  if (retryingMore && lastFailed) return "Unknown";
  if (destination.delivered > 0) return "Healthy";
  return "Idle";
};

/** Whether a destination in this state needs a person: a banner. */
export const needsPerson = (state: State): boolean =>
  state === "Failing" || state === "Failed";

const rank: Readonly<Record<State, number>> = {
  Failing: 0,
  Failed: 1,
  Retrying: 2,
  Unknown: 3,
  Healthy: 4,
  Idle: 5,
};

/** Most in need first; otherwise in the order given. */
export const ordered = <D extends Parameters<typeof of>[0]>(
  destinations: ReadonlyArray<D>,
  retryingMore = false,
): Array<D> =>
  destinations
    .map((destination, index) => ({ destination, index }))
    .sort(
      (a, b) =>
        rank[of(a.destination, retryingMore)] -
          rank[of(b.destination, retryingMore)] || a.index - b.index,
    )
    .map(({ destination }) => destination);

/** The state in a word, as the table says it. */
export const label = (state: State): string =>
  state === "Idle" ? "No deliveries" : state;

/** Why a state is what it is, on hover, where that needs saying. */
export const explain = (state: State): string | undefined =>
  state === "Unknown"
    ? "Last attempt failed; too many deliveries pending to tell whether this one's are retrying"
    : undefined;

/** The dot beside the word. */
export const tone = (state: State): Tone => {
  switch (state) {
    case "Failing":
    case "Failed":
      return "destructive";
    case "Retrying":
    case "Unknown":
      return "warning";
    case "Healthy":
      return "success";
    case "Idle":
      return "none";
  }
};

/**
 * What the destination last answered, as a cell shows it: the status and
 * HTTP's words for it (`503`, `Service Unavailable`), or what happened
 * instead.
 */
export const answer = (
  last: LastAttempt,
): { readonly code: string | null; readonly text: string } => {
  switch (last.outcome) {
    case "Responded":
      return {
        code: String(last.status ?? ""),
        text: Format.reason(last.status ?? 0),
      };
    case "TimedOut":
      return { code: null, text: "Timed out" };
    case "Unreachable":
      return { code: null, text: "Could not connect" };
  }
};

/**
 * The same as a banner's first fact: `503 Service Unavailable`,
 * `Timed out after 5.0 s`, `Could not connect`.
 */
const answered = (last: LastAttempt): string => {
  switch (last.outcome) {
    case "Responded": {
      const { code, text } = answer(last);
      return [code, text].filter(Boolean).join(" ");
    }
    case "TimedOut":
      return `Timed out after ${Format.duration(last.durationMillis)}`;
    case "Unreachable":
      return "Could not connect";
  }
};

/** When the next attempt is, from `now`: `in 4 min`, or `now`. */
export const nextAttempt = (now: DateTime.Utc, at: DateTime.Utc): string =>
  DateTime.isGreaterThan(at, now) ? `in ${Format.between(now, at)}` : "now";

/**
 * What waits on it now: its deliveries pending, those not yet tried and
 * those retrying. An answer from before `pending` was counted says only
 * the retrying.
 */
const waitingOn = (
  destination: Pick<DestinationActivity, "pending" | "retrying">,
): number => Math.max(destination.pending, destination.retrying);

/**
 * How many were delivered, of every delivery the window delivered, those
 * failed now and those waiting on it now: `0 of 12`. A delivery pending,
 * retrying or not yet tried, is not delivered, so it is in the whole and
 * never in the part. One that failed and was replayed and delivered is
 * counted once, delivered: its failure is history. `of` is `null` when
 * what is failed now is not known: the whole cannot be said, and the
 * window's failures would count a replayed one twice.
 */
export const deliveredOf = (
  destination: Pick<
    DestinationActivity,
    "delivered" | "stillFailed" | "pending" | "retrying"
  >,
): { readonly delivered: number; readonly of: number | null } => {
  const failed = failedNow(destination);
  return {
    delivered: destination.delivered,
    of:
      failed === null
        ? null
        : destination.delivered + failed + waitingOn(destination),
  };
};

/**
 * A destination the activity says nothing of: nothing to it in the window,
 * nothing retrying among what was read, no attempt known. It stands as
 * Idle, or Unknown when not every pending delivery was read.
 */
export const quiet = (destination: string): DestinationActivity => ({
  destination,
  delivered: 0,
  failed: 0,
  stillFailed: 0,
  retried: 0,
  pending: 0,
  retrying: 0,
  nextAttemptAt: null,
  lastAttempt: null,
});

/** What it last answered, in the fewest words: `503`, `timed out`. */
export const lastAnswer = (last: LastAttempt): string => {
  switch (last.outcome) {
    case "Responded":
      return String(last.status ?? "");
    case "TimedOut":
      return "timed out";
    case "Unreachable":
      return "could not connect";
  }
};

/**
 * The line the map gives a destination under its address: how many were
 * delivered of what was owed it, and what it last answered.
 */
export const mapLine = (
  destination: Pick<
    DestinationActivity,
    | "delivered"
    | "failed"
    | "stillFailed"
    | "pending"
    | "retrying"
    | "lastAttempt"
  >,
): string => {
  const share = deliveredOf(destination);
  const parts = [
    share.of === 0
      ? null
      : share.of === null
        ? `${Format.count(share.delivered)} delivered`
        : `${Format.count(share.delivered)} of ${Format.count(share.of)} delivered`,
    destination.lastAttempt === null
      ? null
      : `last answer ${lastAnswer(destination.lastAttempt)}`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "Nothing sent to it yet" : parts.join(" · ");
};

const deliveries = (count: number): string =>
  `${Format.count(count)} ${count === 1 ? "delivery" : "deliveries"}`;

/** One link a banner offers. */
export interface Action {
  readonly label: string;
  /** What the Deliveries list is narrowed to. */
  readonly status: "pending" | "failed";
  /** One destination, or every one. */
  readonly destination: string | null;
}

/**
 * What a banner says of one or more destinations that need a person: a
 * title, a line of facts under it, and its links.
 */
export interface Alert {
  readonly title: string;
  readonly text: string;
  readonly actions: ReadonlyArray<Action>;
}

/**
 * The banner for a destination that needs a person, or `undefined` for one
 * that does not. Its line is facts, each once: what it last answered and
 * when, what is retrying and when the next attempt is, what failed for
 * good and is failed still (`503 Service Unavailable · 2m ago · 6 failed,
 * not retried`); the window is the screen's. When what is failed still is
 * not known, it says what the window saw fail, in the window's words
 * (`span`: `14 failed in the last hour`), and its link counts nothing. A Failing banner and a
 * Failed one say the same facts and offer the same links, and differ only
 * in their title: a destination that answers again (Failed) may still
 * have deliveries retrying, which wait on it all the same. Its link to
 * what waits, there whenever something is retrying, opens every pending
 * delivery to it, those not yet tried included, and counts them all,
 * unless not every pending delivery was read (`retryingMore`): then it
 * counts none.
 */
export const alertOf = (
  destination: DestinationActivity,
  now: DateTime.Utc,
  retryingMore = false,
  span = "the window",
): Alert | undefined => {
  const state = of(destination, retryingMore);
  if (!needsPerson(state)) return undefined;
  const { destination: name, retrying, lastAttempt } = destination;
  const known = failedNow(destination);
  // Not known: what the window saw fail, said as that, and never as what
  // is failed now.
  const failed = known ?? destination.failed;
  // Its last answer says whether it answers again (`200 OK`), when
  // replaying what failed is worth it.
  const last =
    lastAttempt === null
      ? []
      : [answered(lastAttempt), Format.ago(now, lastAttempt.at)];
  const waits =
    retrying === 0
      ? []
      : [
          `${Format.count(retrying)} retrying`,
          ...(destination.nextAttemptAt === null
            ? []
            : [`next attempt ${nextAttempt(now, destination.nextAttemptAt)}`]),
        ];
  const ranOut =
    failed === 0
      ? []
      : known === null
        ? [`${Format.count(failed)} failed in ${span}`]
        : [`${Format.count(failed)} failed, not retried`];
  const pending: ReadonlyArray<Action> =
    retrying === 0
      ? []
      : [
          {
            label: retryingMore
              ? "View pending deliveries"
              : `View ${deliveries(waitingOn(destination))}`,
            status: "pending",
            destination: name,
          },
        ];
  const lost: ReadonlyArray<Action> =
    failed === 0
      ? []
      : [
          {
            label:
              known === null
                ? "View failed deliveries"
                : `View ${Format.count(failed)} failed`,
            status: "failed",
            destination: name,
          },
        ];
  return {
    title:
      state === "Failing"
        ? `${name} is failing`
        : failed === 1
          ? `A delivery to ${name} failed`
          : `Deliveries to ${name} failed`,
    text: [...last, ...waits, ...ranOut].join(" · "),
    actions: [...pending, ...lost],
  };
};

/** More than this many destinations needing a person are said in one banner. */
export const alertsApart = 2;

/**
 * One banner for several destinations that need a person: their names, and
 * links to every pending delivery (when any of them, Failing or Failed, has
 * deliveries retrying) and every failed one. The links open
 * those lists whole, every destination's, so they give no count: a count
 * of these destinations' deliveries would not be what the list shows.
 */
export const alertOfSeveral = (
  destinations: ReadonlyArray<DestinationActivity>,
): Alert => {
  const names = destinations.map((each) => each.destination);
  const listed =
    names.length <= 3
      ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
      : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  const retrying = destinations.some((each) => each.retrying > 0);
  const failed = destinations.some(mayBeFailed);
  return {
    title: `${Format.count(destinations.length)} destinations need attention`,
    text: listed,
    actions: [
      ...(retrying
        ? [
            {
              label: "View pending deliveries",
              status: "pending" as const,
              destination: null,
            },
          ]
        : []),
      ...(failed
        ? [
            {
              label: "View failed deliveries",
              status: "failed" as const,
              destination: null,
            },
          ]
        : []),
    ],
  };
};
