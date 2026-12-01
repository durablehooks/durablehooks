/**
 * What the dashboard does with its watcher's socket (docs/relay.md, section
 * 1, "Watchers"): what each frame and each close leads to, where it resumes
 * from, when the screens read everything again, and how long it waits.
 * Pure, so every case is tested in a table; `services/Watcher.ts` holds the
 * socket and does what these rules say.
 *
 * The behaviour is `dh tail`'s (`apps/cli/src/TailRules.ts`,
 * `RelayRules.ts`), which a browser cannot import, so it is written again
 * here for what the dashboard needs:
 *
 * - The first connection asks for rows from now, each later one for the
 *   rows after the last it was told, and a row already seen is skipped.
 * - A row is not shown, it is a reason to read: a delivery's event makes
 *   the lists and counts under `DeliveriesTag` read again, and the page of
 *   the one request it is about (`requests`); routing's makes routing read
 *   again, a secret's or a check's makes what is under `VerificationTag`
 *   read again, an issue's (and an attempt's, which counts in one) the
 *   issues under `IssuesTag`, and a kind this build does not know makes
 *   nothing read.
 *   A delivery's row written before it named its request reads every
 *   request's page, as a burst about more than `requestsNamedAtMost` does.
 * - `ListenerChanged` (a machine connected, was replaced, or left) makes
 *   the environment's presence read again, at once, so "connected" is
 *   shown as it happens rather than at presence's next half-minute read.
 *   It has no sequence, so it moves no cursor and is never skipped.
 * - One read at a time: what is asked for while a read is under way is
 *   read when it lands, since asking sooner would start it over.
 * - It reads everything once when it starts to watch with a gap behind it:
 *   the first connection (rows from before it were not sent), one after
 *   `missed`, and one after a drop. Only a resume after 4003, the socket's
 *   hour, has none. The first connection's is not a second read: the page
 *   holds its screens until the stream has begun, for at most
 *   `holdMillis`, and reads everything as it shows them
 *   (`EnvironmentPage`'s `OpenScreens`). Only a socket slower than that,
 *   or one that failed, leaves the gap to be read when it does begin.
 * - 4003 connects again at once; 4002, 1007 and 1008 stop it, since the
 *   page and the relay disagree about the protocol and a reload is the
 *   cure; 4005 (the environment has all the watchers it allows) and a
 *   socket that never opens wait long; any other drop waits briefly.
 *
 * The timings the dashboard keeps are here too, in one place, so the
 * service, the queries and the words on the screen cannot disagree.
 */
import {
  type Change,
  CloseCode,
  eventOf,
  protocolVersion,
  type WatchDown,
} from "@durablehooks/api/Relay";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Option, Schema } from "effect";

// The timings.

/**
 * The most often the screens read again because of what was pushed: the
 * first change is read at once, and whatever arrives in the next second
 * is read once at its end. A busy environment writes many rows a second,
 * and each read is a page of a list, so the screen keeps up within a
 * second without reading once per row.
 */
export const readEveryMillis = 1_000;

/**
 * While nothing is pushed (before the socket is up, after it drops, or
 * when it cannot be had), the screens read again this often, as they did
 * before the socket existed: never worse than that.
 */
export const pollEverySeconds = 5;

/** Routing changes rarely, so polling reads it on every third tick only. */
export const routingEveryPolls = 3;

/**
 * While the socket is up, each screen still reads on its own this often,
 * in case a row is ever lost on the way: slow enough to cost nothing, and
 * the longest a screen can be behind if one is.
 */
export const safetyRead = "1 minute";

/**
 * The longest the page holds its screens for the socket when it first
 * shows an environment. What a screen reads before the stream begins may
 * miss a row written meanwhile, so it would have to be read again once
 * the stream begins; held until then, it is read once. The socket is
 * usually up within a tenth of a second; one slower than this, or one
 * that failed, is not waited for, and the screens read twice.
 */
export const holdMillis = 1_000;

/**
 * How long the screens' first reads, once shown, count as a read under
 * way. A change pushed while they are in flight would restart them, as
 * any invalidation restarts a read in flight, so it waits in `owed` and is
 * read when they are taken to have landed. Effect UI tells the page
 * nothing of a child screen's reads, so they are taken to have landed
 * after this long: the second the page already promises to keep up
 * within. A first read slower than this can still be restarted, once.
 */
export const firstReadsMillis = readEveryMillis;

/** The waits after a drop: 1 second, doubling to 30. */
export const quickBaseMillis = 1_000;
export const quickMaxMillis = 30_000;
/**
 * The waits when the socket was refused or never opened: 15 seconds,
 * doubling to 2 minutes. The screens are polled meanwhile, so nothing is
 * lost by waiting, and a socket refused for being one too many, or by an
 * API that is down, would be refused again if asked at once.
 */
export const slowBaseMillis = 15_000;
export const slowMaxMillis = 120_000;

// What the person is told.

/**
 * How fresh what the screens show is kept:
 *
 * - `live`: the socket is up, and what happens is pushed.
 * - `polling`: it is not (yet), so the screens read every few seconds.
 * - `reload`: the relay speaks a newer protocol than this page, so the
 *   page stopped asking and polls; a reload brings the page that speaks it.
 */
export const Freshness = Schema.Literals(["live", "polling", "reload"]);
export type Freshness = typeof Freshness.Type;

// What to read again.

/**
 * The most requests one read names. A request's own page is read again
 * only for a change about that request, so a read names the requests its
 * changes were about; a burst about more than this reads every request's
 * page (`all`) instead, so a read never carries a list that grows with
 * the burst. Only a page shown reads anything: the others are only marked
 * stale.
 */
export const requestsNamedAtMost = 10;

/**
 * Whose own page to read again: these requests' (none, when empty), or
 * every one's.
 */
export const Requests = Schema.Union([
  Schema.Literal("all"),
  Schema.Array(RequestId),
]);
export type Requests = typeof Requests.Type;

/**
 * What the screens must read again: the deliveries' lists and counts,
 * their routing, who is listening to the environment, what verification
 * says (a request's verdict, the sources' secrets and state), the issues,
 * and the pages of the requests the changes were about.
 */
export const Reads = Schema.Struct({
  deliveries: Schema.Boolean,
  routing: Schema.Boolean,
  presence: Schema.Boolean,
  verification: Schema.Boolean,
  issues: Schema.Boolean,
  requests: Requests,
});
export type Reads = typeof Reads.Type;

export const nothing: Reads = {
  deliveries: false,
  routing: false,
  presence: false,
  verification: false,
  issues: false,
  requests: [],
};
export const everything: Reads = {
  deliveries: true,
  routing: true,
  presence: true,
  verification: true,
  issues: true,
  requests: "all",
};

/** Both lists of requests, or every request once they name too many. */
const mergeRequests = (one: Requests, other: Requests): Requests => {
  if (one === "all" || other === "all") return "all";
  const both = [...new Set([...one, ...other])];
  return both.length > requestsNamedAtMost ? "all" : both;
};

export const merge = (one: Reads, other: Reads): Reads => ({
  deliveries: one.deliveries || other.deliveries,
  routing: one.routing || other.routing,
  presence: one.presence || other.presence,
  verification: one.verification || other.verification,
  issues: one.issues || other.issues,
  requests: mergeRequests(one.requests, other.requests),
});

export const isNothing = (reads: Reads): boolean =>
  !reads.deliveries &&
  !reads.routing &&
  !reads.presence &&
  !reads.verification &&
  !reads.issues &&
  reads.requests !== "all" &&
  reads.requests.length === 0;

/** The request a row is about, or every one when it does not say. */
const about = (requestId: RequestId | undefined): Requests =>
  requestId === undefined ? "all" : [requestId];

/**
 * What a row makes the screens read again. A secret set, rolled or
 * removed changes a source's state and its secret's: verification. A held
 * request checked again changes its verdict and may give it deliveries:
 * verification, and the requests and deliveries both. An issue opened,
 * acknowledged or resolved changes the issues; and so does every attempt,
 * which counts in an issue whether or not it opens or resolves one. Every
 * delivery's row changes the lists and counts, and the page of the
 * request it is about. A row written before a delivery's rows named their
 * request (it is optional on them, for the rows already in the log)
 * cannot say which page it touched, so it reads every request's.
 */
export const readsOf = (change: Change): Reads =>
  Option.match(eventOf(change), {
    // A kind this build does not know: it cannot say what it changed.
    onNone: () => nothing,
    onSome: (event): Reads => {
      switch (event._tag) {
        case "RoutingApplied":
          return { ...nothing, routing: true };
        case "SecretSet":
        case "SecretRolled":
        case "SecretRemoved":
          return { ...nothing, verification: true };
        case "RequestCheckedAgain":
          return {
            ...nothing,
            deliveries: true,
            verification: true,
            requests: about(event.requestId),
          };
        case "IssueOpened":
        case "IssueAcknowledged":
        case "IssueResolved":
          return { ...nothing, issues: true };
        case "AttemptRecorded":
          return {
            ...nothing,
            deliveries: true,
            issues: true,
            requests: about(event.requestId),
          };
        default:
          return {
            ...nothing,
            deliveries: true,
            requests: about(event.requestId),
          };
      }
    },
  });

// One read at a time.

/**
 * The longest a read is waited for before the next may start. Asking to
 * read again restarts a read still in flight (the query cache interrupts
 * it), so a read slower than the changes arriving would be started over
 * for ever and the screen never brought up to date, while it said Live.
 * So what is asked for while a read is under way waits for it to land,
 * and is read then. A read that takes longer than this is not waited for:
 * it is as good as failed, and the next is asked.
 */
export const readWithin = "10 seconds";

/** Whether a read is under way, and what was asked for meanwhile. */
export interface Reading {
  readonly reading: boolean;
  readonly owed: Reads;
}

/** No read under way, and nothing waiting for one. */
export const idle: Reading = { reading: false, owed: nothing };

/** What to hold, and what to read now, if anything. */
export interface Turn {
  readonly state: Reading;
  /** `nothing` when there is nothing to read now. */
  readonly read: Reads;
}

/** `asked` is to be read: now, or once the read under way has landed. */
export const ask = (state: Reading, asked: Reads): Turn =>
  isNothing(asked)
    ? { state, read: nothing }
    : state.reading
      ? { state: { ...state, owed: merge(state.owed, asked) }, read: nothing }
      : { state: { reading: true, owed: nothing }, read: asked };

/** The read under way has landed: what waited for it is read now. */
export const landed = (state: Reading): Turn =>
  isNothing(state.owed)
    ? { state: idle, read: nothing }
    : { state: { reading: true, owed: nothing }, read: state.owed };

/**
 * What tick `n` (from 1) of polling reads. Never presence: its query reads
 * itself every half minute, pushed or not. Verification changes as rarely
 * as routing, and is read as often. Issues change with attempts, so they
 * are read on every tick, as the deliveries are. Nothing says which
 * request changed, so a request's own page is read on every tick, as the
 * lists are.
 */
export const pollReads = (tick: number): Reads => ({
  deliveries: true,
  routing: tick % routingEveryPolls === 0,
  presence: false,
  verification: tick % routingEveryPolls === 0,
  issues: true,
  requests: "all",
});

/**
 * Whether what a command changes is pushed to the page that ran it, to be
 * read there, one read at a time (`ask`): only while the socket is up. A
 * command that also invalidated it would restart that read in flight; one
 * run while the page polls invalidates it, so the person sees their own
 * change at once.
 */
export const pushes = (freshness: Freshness): boolean => freshness === "live";

// Where it is.

/** Where the dashboard is in the change log, across its connections. */
export interface Cursor {
  /** The last row it was told of, or where its last `Watching` started. */
  readonly last: Option.Option<number>;
  /** Rows may have been written that it will not be sent. */
  readonly gap: boolean;
}

/** Before the first connection: nothing seen, and everything before it unsent. */
export const start: Cursor = { last: Option.none(), gap: true };

/** What to ask for on connecting: from now, or after the last row seen. */
export const eventsFrom = (cursor: Cursor): string =>
  Option.match(cursor.last, {
    onNone: () => "now",
    onSome: (sequence) => String(sequence),
  });

/**
 * The watcher's address: the page's own origin with its scheme made `ws`
 * or `wss`, so the socket is the dashboard's, carries its cookie, and is
 * allowed by `connect-src 'self'`.
 */
export const watchUrl = (
  origin: string,
  environmentId: string,
  cursor: Cursor,
): string => {
  const url = new URL(
    `/v1/environments/${encodeURIComponent(environmentId)}/relay`,
    origin.replace(/^http/, "ws"),
  );
  url.search = new URLSearchParams({
    protocol: protocolVersion,
    events: eventsFrom(cursor),
  }).toString();
  return url.toString();
};

/** What to do about a frame. */
export type Step =
  /** The stream starts: beat at this pace, and read this. */
  | {
      readonly _tag: "Watching";
      readonly heartbeatSeconds: number;
      readonly reads: Reads;
    }
  /** A row: read this again. */
  | { readonly _tag: "Read"; readonly reads: Reads }
  /** A row seen before. */
  | { readonly _tag: "Skip" };

export const onFrame = (
  cursor: Cursor,
  frame: WatchDown,
): readonly [Cursor, Step] => {
  switch (frame._tag) {
    case "Watching":
      // The stream resumes after `after`, whatever was asked: past the
      // replay bound it is the newest row.
      return [
        { last: Option.some(frame.after), gap: false },
        {
          _tag: "Watching",
          heartbeatSeconds: frame.heartbeatSeconds,
          reads: frame.missed || cursor.gap ? everything : nothing,
        },
      ];
    case "Change":
      if (Option.isSome(cursor.last) && frame.sequence <= cursor.last.value) {
        return [cursor, { _tag: "Skip" }];
      }
      return [
        { ...cursor, last: Option.some(frame.sequence) },
        { _tag: "Read", reads: readsOf(frame) },
      ];
    case "ListenerChanged":
      return [cursor, { _tag: "Read", reads: { ...nothing, presence: true } }];
  }
};

// How it ends.

/** How a connection ended. */
export type Ending =
  /** The socket was closed, with this code. */
  | { readonly _tag: "Closed"; readonly code: number }
  /** No `pong` came in time, and it was dropped. */
  | { readonly _tag: "Silent" }
  /** It never opened: refused, or nothing answered. */
  | { readonly _tag: "NotOpened" };

/** What to do once a connection has ended. */
export type Next =
  | { readonly _tag: "Stop" }
  | { readonly _tag: "Reconnect"; readonly wait: "none" | "quick" | "slow" };

/** The closes after which connecting again would be refused the same way. */
const disagreeing: ReadonlySet<number> = new Set([
  CloseCode.unsupported,
  CloseCode.unreadable,
  CloseCode.violation,
]);

export const after = (ending: Ending): Next => {
  switch (ending._tag) {
    case "NotOpened":
      return { _tag: "Reconnect", wait: "slow" };
    case "Silent":
      return { _tag: "Reconnect", wait: "quick" };
    case "Closed":
      if (disagreeing.has(ending.code)) {
        return { _tag: "Stop" };
      }
      if (ending.code === CloseCode.aged) {
        return { _tag: "Reconnect", wait: "none" };
      }
      if (ending.code === CloseCode.full) {
        return { _tag: "Reconnect", wait: "slow" };
      }
      return { _tag: "Reconnect", wait: "quick" };
  }
};

/** The cursor once a connection has ended: only its hour leaves no gap. */
export const afterEnding = (cursor: Cursor, ending: Ending): Cursor => ({
  ...cursor,
  gap:
    cursor.gap || !(ending._tag === "Closed" && ending.code === CloseCode.aged),
});

/**
 * How many connections in a row have failed, once one has ended: the count
 * starts over when that one began to watch, so the next wait is the
 * shortest.
 */
export const failuresAfter = (failures: number, watched: boolean): number =>
  watched ? 0 : failures;

/**
 * How long to wait before connecting again, after `failures` connections in
 * a row that failed (0 before the first wait). `jitter` is uniform in
 * [0, 1); it spreads the wait over 80% to 120% of the doubling, so tabs
 * dropped together do not all come back together, never above the cap.
 */
export const waitMillis = (
  wait: "none" | "quick" | "slow",
  failures: number,
  jitter: number,
): number => {
  if (wait === "none") {
    return 0;
  }
  const [base, max] =
    wait === "quick"
      ? [quickBaseMillis, quickMaxMillis]
      : [slowBaseMillis, slowMaxMillis];
  const doubled = base * 2 ** Math.min(failures, 16);
  return Math.min(max, Math.round(doubled * (0.8 + 0.4 * jitter)));
};
