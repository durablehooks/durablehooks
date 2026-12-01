/**
 * Whether Acme can reach the service, tick by tick, and when that is worth
 * saying in Slack (`Telling.ts` says it).
 *
 * The service has two parts a customer reaches: ingest, which Acme sends
 * webhooks to, and the API, which it reads and replays through. Each is
 * judged on its own, from the calls a tick made to it: a call the service
 * answered below 500 (a 4xx included: a refusal is an answer) means it
 * could be reached; one it gave no answer to, or answered 5xx, means it
 * could not. A part is down for a tick only when every call to it failed,
 * and a tick that made no call to it (the routing kept, nothing due to
 * read, sending stopped by Acme's own ledger or budget) says nothing of
 * it: what Acme failed to do is never the service's doing.
 *
 * It is said down once it has been down `downAfterTicks` ticks in a row,
 * and said reachable again at the first tick after that one of its calls
 * is answered. Three, at a tick a minute: one tick's calls failing is
 * often a blip (a deploy of the service rolling out, one connection lost),
 * and two in a row still can be; three minutes in which nothing answered
 * is an outage a customer would notice.
 *
 * Only statuses are kept, never what a call's error said: an error of the
 * HTTP client names the address it called.
 */
import { DateTime } from "effect";

/** The parts of the service a customer reaches. */
export type Part = "ingest" | "api";

export const parts: ReadonlyArray<Part> = ["ingest", "api"];

/** Ticks in a row a part must be down before it is said to be. */
export const downAfterTicks = 3;

/**
 * Whether a call failed to reach the service: no answer (`null`, or
 * ingest's `0`), or a 5xx.
 */
export const failed = (status: number | null): boolean =>
  status === null || status === 0 || status >= 500;

/** What one tick's calls to a part came to. */
export type Observation =
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Up" }
  | {
      readonly _tag: "Down";
      /** The failures, briefly: `no answer ×2, answered 503 ×1`. */
      readonly detail: string;
    };

/** One tick's calls to a part, by the status each was answered with. */
export const observe = (
  statuses: ReadonlyArray<number | null>,
): Observation => {
  if (statuses.length === 0) {
    return { _tag: "Unknown" };
  }
  if (statuses.some((status) => !failed(status))) {
    return { _tag: "Up" };
  }
  const counts = new Map<string, number>();
  for (const status of statuses) {
    const said =
      status === null || status === 0 ? "no answer" : `answered ${status}`;
    counts.set(said, (counts.get(said) ?? 0) + 1);
  }
  return {
    _tag: "Down",
    detail: [...counts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([said, count]) => `${said} ×${count}`)
      .join(", "),
  };
};

/** How a part stands, as kept between ticks. */
export interface ReachState {
  /** Whether it has been said to be down, and not yet to be back. */
  readonly down: boolean;
  /** Ticks in a row it has been down. */
  readonly failing: number;
  /** The first of those ticks; `null` while it is not failing. */
  readonly since: DateTime.Utc | null;
  /** The last of those ticks' failures, briefly. */
  readonly detail: string | null;
}

export const reachable: ReachState = {
  down: false,
  failing: 0,
  since: null,
  detail: null,
};

/** What a part's step has to say. */
export type ReachChange =
  | {
      readonly _tag: "Down";
      readonly part: Part;
      readonly since: DateTime.Utc;
      readonly ticks: number;
      readonly detail: string;
    }
  | {
      readonly _tag: "Back";
      readonly part: Part;
      /** When it was first found down. */
      readonly since: DateTime.Utc | null;
      readonly at: DateTime.Utc;
    };

export interface ReachStep {
  /** The state after this tick. */
  readonly next: ReachState;
  /** What to say, if anything changed that is worth saying. */
  readonly say: ReachChange | null;
  /**
   * The state to keep instead of `next` if the saying could not be made:
   * the tick counted, the change not, so the next tick says it again.
   */
  readonly unsaid: ReachState;
}

/** A part's state after a tick that observed it so, at `now`. */
export const step = (
  part: Part,
  state: ReachState,
  observation: Observation,
  now: DateTime.Utc,
): ReachStep => {
  switch (observation._tag) {
    case "Unknown":
      return { next: state, say: null, unsaid: state };
    case "Up": {
      if (state.down) {
        return {
          next: reachable,
          say: { _tag: "Back", part, since: state.since, at: now },
          unsaid: state,
        };
      }
      return { next: reachable, say: null, unsaid: reachable };
    }
    case "Down": {
      const failing = state.failing + 1;
      const since = state.since ?? now;
      const counted: ReachState = {
        down: state.down,
        failing,
        since,
        detail: observation.detail,
      };
      if (!state.down && failing >= downAfterTicks) {
        return {
          next: { ...counted, down: true },
          say: {
            _tag: "Down",
            part,
            since,
            ticks: failing,
            detail: observation.detail,
          },
          unsaid: counted,
        };
      }
      return { next: counted, say: null, unsaid: counted };
    }
  }
};

/** Whether two states are the same, so nothing need be written. */
export const same = (a: ReachState, b: ReachState): boolean =>
  a.down === b.down &&
  a.failing === b.failing &&
  a.detail === b.detail &&
  (a.since === null || b.since === null
    ? a.since === b.since
    : DateTime.toEpochMillis(a.since) === DateTime.toEpochMillis(b.since));
