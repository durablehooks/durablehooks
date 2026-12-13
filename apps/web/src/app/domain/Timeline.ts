/**
 * Every line a request's timeline says (docs/timeline.md, "What a person
 * sees"), each a short state and not a sentence: each stage's state in a
 * word or two, as its row says it, and the longer line its detail heads
 * with; when it did nothing, why; a lane's state, its waits, marks and how
 * it ended;
 * each attempt as words a screen reader reads; who replayed; what we
 * added to an attempt, a signature described and never its value; and
 * what is chosen when the address chooses nothing.
 *
 * The timeline itself is the API's (`@durablehooks/api/Timeline`), worked
 * out on the server: nothing here decides what happened, only how it is
 * said, in the product's own words. A verdict is said as
 * `Verdict.ts` says it everywhere else.
 *
 * Pure, so every case is a row in a table.
 */
import type { Timeline, TimelineCheck } from "@durablehooks/api/Timeline";
import type {
  AttemptStep,
  Lane,
  NextStep,
  Step,
} from "@durablehooks/delivery/domain/RequestTimeline";
import type { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type {
  AddedHeader,
  Signer,
} from "@durablehooks/delivery/domain/SentHeaders";
import type { FailureReason } from "@durablehooks/signatures/domain/FailureReason";
import { notSentPrefix } from "@durablehooks/delivery/domain/Delivery";
import { DateTime } from "effect";
import * as Format from "#lib/format";
import * as Verdict from "./Verdict.ts";

type Stages = Timeline["stages"][number];
export type ReceivedStage = Extract<Stages, { readonly _tag: "Received" }>;
export type VerifyStage = Extract<Stages, { readonly _tag: "Verify" }>;
export type RouteStage = Extract<Stages, { readonly _tag: "Route" }>;
export type DeliverStage = Extract<Stages, { readonly _tag: "Deliver" }>;
export type Attempt = typeof AttemptStep.Type;
export type Next = typeof NextStep.Type;
export type StageState = Stages["state"];

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

const millisBetween = (from: DateTime.Utc, to: DateTime.Utc): number =>
  DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from);

// Lengths of time.

/**
 * A length of time as the timeline writes it, as exact as is worth
 * reading: `84 ms`, `1.2 s`, `30 s`, `4 m 12 s`, `2 h 4 m`, `2 d 3 h`.
 */
export const length = (millis: number): string => {
  const ms = Math.max(0, millis);
  if (ms < S) return `${Math.round(ms)} ms`;
  if (ms < 10 * S) return `${(ms / S).toFixed(1)} s`;
  if (ms < M) return `${Math.round(ms / S)} s`;
  if (ms < H) {
    const minutes = Math.floor(ms / M);
    const seconds = Math.round((ms % M) / S);
    return seconds === 0 || seconds === 60
      ? `${minutes + (seconds === 60 ? 1 : 0)} m`
      : `${minutes} m ${seconds} s`;
  }
  if (ms < D) {
    const hours = Math.floor(ms / H);
    const minutes = Math.round((ms % H) / M);
    return minutes === 0 || minutes === 60
      ? `${hours + (minutes === 60 ? 1 : 0)} h`
      : `${hours} h ${minutes} m`;
  }
  const days = Math.floor(ms / D);
  const hours = Math.round((ms % D) / H);
  return hours === 0 || hours === 24
    ? `${days + (hours === 24 ? 1 : 0)} d`
    : `${days} d ${hours} h`;
};

const unit = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * A length of time as it is read out: `84 milliseconds`, `1.2 seconds`,
 * `4 minutes 12 seconds`. The words beside a bar, for a screen reader.
 */
export const spoken = (millis: number): string => {
  const ms = Math.max(0, millis);
  if (ms < S) return unit(Math.round(ms), "millisecond");
  if (ms < 10 * S) {
    const seconds = (ms / S).toFixed(1);
    return `${seconds} second${seconds === "1.0" ? "" : "s"}`;
  }
  const said = length(ms);
  const words: Record<string, string> = {
    s: "second",
    m: "minute",
    h: "hour",
    d: "day",
  };
  return said
    .split(" ")
    .reduce<Array<string>>((parts, piece, index, all) => {
      if (index % 2 === 0) {
        const count = Number(piece);
        const word = words[all[index + 1] ?? ""] ?? "";
        parts.push(unit(count, word));
      }
      return parts;
    }, [])
    .join(" ");
};

/** When something happened, to the millisecond: `12:00:00.041`. */
export const clockMillis = (time: DateTime.Utc): string =>
  `${Format.clock(time)}.${String(DateTime.toPartsUtc(time).millisecond).padStart(3, "0")}`;

const shortDay = (time: DateTime.Utc): string => {
  const [day = "", month = ""] = Format.day(time).split(" ");
  return `${day} ${month}`;
};

/**
 * A clock written on the axis where a burst begins: the day as well for
 * the first, and for one on a day after the clock before it.
 */
export const axisClock = (
  time: DateTime.Utc,
  before: DateTime.Utc | undefined,
): string =>
  before === undefined || Format.day(before) !== Format.day(time)
    ? `${shortDay(time)} ${Format.clock(time)}`
    : Format.clock(time);

// Who did it.

/** A member by the label a replay or a check made again records. */
export type Names = ReadonlyMap<string, string>;

/**
 * Who asked, after the verb: ` by Sam` for a member, ` by a member` for
 * one no longer in the workspace (or not yet read), ` with an API key`,
 * and nothing with sign-in off (`anyone`) or where it was not recorded.
 * As `SourceSetup.byWhom` says who set a secret, with the person named.
 */
export const byWhom = (label: string | null, names: Names): string => {
  if (label === null || label === "anyone") {
    return "";
  }
  if (label === "durablehooks") {
    return " by Durablehooks";
  }
  if (label.startsWith("key_")) {
    return " with an API key";
  }
  const name = names.get(label);
  return name === undefined || name.trim() === ""
    ? " by a member"
    : ` by ${name}`;
};

/** Whether a label names a member, whose name is worth reading. */
export const namesMember = (label: string | null): boolean =>
  label !== null &&
  label !== "anyone" &&
  label !== "durablehooks" &&
  !label.startsWith("key_");

/** Every label the timeline records of who asked for something. */
export const labels = (timeline: Timeline): ReadonlyArray<string> => [
  ...verifyOf(timeline).checks.flatMap((check) =>
    check.by === null ? [] : [check.by],
  ),
  ...timeline.lanes.flatMap((lane) =>
    lane.steps.flatMap((step) =>
      (step._tag === "Replayed" || step._tag === "Cancelled") &&
      step.by !== null
        ? [step.by]
        : [],
    ),
  ),
];

// The stages.

const fallbackVerify: VerifyStage = {
  _tag: "Verify",
  state: "idle",
  checks: [],
  why: "notVerified",
};

/** The timeline's Verify stage. */
export const verifyOf = (timeline: Timeline): VerifyStage =>
  timeline.stages.find(
    (stage): stage is VerifyStage => stage._tag === "Verify",
  ) ?? fallbackVerify;

/** The timeline's Route stage. */
export const routeOf = (timeline: Timeline): RouteStage =>
  timeline.stages.find(
    (stage): stage is RouteStage => stage._tag === "Route",
  ) ?? {
    _tag: "Route",
    state: "idle",
    at: null,
    destinations: [],
    why: "noConnection",
  };

/** The timeline's Deliver stage. */
export const deliverOf = (timeline: Timeline): DeliverStage =>
  timeline.stages.find(
    (stage): stage is DeliverStage => stage._tag === "Deliver",
  ) ?? {
    _tag: "Deliver",
    state: "idle",
    delivered: 0,
    failed: 0,
    pending: 0,
    why: "unrouted",
  };

/** A stage's title, also for one this dashboard does not know yet. */
export const stageTitle = (stage: { readonly _tag: string }): string =>
  stage._tag;

/** What a reason comes to, in a few words for a stage's line. */
export const reasonTitle = (reason: FailureReason): string => {
  switch (reason._tag) {
    case "NoMatch":
      return "Signature did not match";
    case "NoSecret":
      return "No secret to check with";
    case "MissingHeader":
      return "Signature missing";
    case "MalformedHeader":
      return "Signature unreadable";
    case "TimestampOutside":
      return "Signed outside the time allowed";
  }
};

/** Whether a check failed. */
const failed = (check: TimelineCheck): boolean =>
  check.verification?.status === "failed";

/** What one check came to, as its mark on the Verify row says. */
export const checkLine = (check: TimelineCheck, names: Names): string => {
  const verification = check.verification;
  if (check.kind === "arrival") {
    if (verification === null) {
      return "Not checked";
    }
    if (verification.status === "verified") {
      return `Verified as ${Verdict.schemeTitle(verification.scheme)}`;
    }
    // Held or delivered anyway is the stage's own line: the check says why.
    const reason = Verdict.reasonOf(verification.check);
    return reason === undefined ? "Failed" : reasonTitle(reason);
  }
  const by = byWhom(check.by, names);
  switch (check.outcome) {
    case "verified":
      return `Checked again${by} · verified, released`;
    case "released":
      return `Checked again${by} · released`;
    default:
      return `Checked again${by} · still held`;
  }
};

/**
 * The Verify stage's state, as its row says it: `Verified`, `Held`,
 * `Failed, delivered`, `Not verified`; a held one checked again and let
 * through, `Verified` or `Released`. Why it failed, and every check, are
 * the stage's detail; the drawing shows when each was made.
 */
export const verifyWord = (stage: VerifyStage): string => {
  const last = stage.checks.at(-1);
  if (stage.state === "idle" || last === undefined) {
    return "Not verified";
  }
  if (last.verification === null) {
    return "Released";
  }
  const mark = Verdict.markOf(last.verification);
  if (mark === "verified") {
    return stage.checks.length > 1 && last.outcome === "released"
      ? "Released"
      : "Verified";
  }
  return mark === null ? "Failed" : Verdict.markLabels[mark];
};

/** Why Verify did nothing, with the source named as code. */
export const notVerified = (
  source: string | null,
): { readonly text: string; readonly code: string | null } =>
  source === null
    ? { text: "Not verified: the path names no source", code: null }
    : { text: "Not verified: {} does not verify its webhooks", code: source };

/** The Route stage in a line, as its detail says it in its head. */
export const routeLine = (stage: RouteStage, source: string | null): string => {
  // Held: the Verify stage says so, and this one did nothing.
  if (stage.state === "waiting") {
    return "Skipped";
  }
  if (stage.state === "idle") {
    return source === null ? "No source" : `No connection for ${source}`;
  }
  const count = stage.destinations.length;
  return `Sent to ${count === 1 ? "1 destination" : `${count} destinations`}`;
};

/** The Route stage's state, as its row says it. */
export const routeWord = (stage: RouteStage): string =>
  stage.state === "waiting"
    ? "Skipped"
    : stage.state === "idle"
      ? "Not routed"
      : "Routed";

/** The next attempt a lane is waiting for, if it is. */
export const nextOf = (lane: Lane): Next | undefined =>
  lane.steps.find((step): step is Next => step._tag === "Next");

/** What a pending lane is waiting for. */
const waitingFor = (lane: Lane): "next" | "machine" | "paused" | "none" => {
  const last = lane.steps.at(-1);
  if (last?._tag === "Next") return "next";
  if (last?._tag === "Waited" && last.to === null) {
    return last.reason === "paused" ? "paused" : "machine";
  }
  return "none";
};

/**
 * The Deliver stage's state, as its row says it when it has no lane to
 * say it for it: `Skipped` (held, or sent nowhere), `Cancelled` (every
 * delivery cancelled by hand); else how its deliveries stand together.
 */
export const deliverWord = (stage: DeliverStage): string => {
  const { delivered, failed: failures, pending } = stage;
  if (delivered + failures + pending === 0 && (stage.cancelled ?? 0) > 0) {
    return "Cancelled";
  }
  if (stage.state === "idle" || delivered + failures + pending === 0) {
    return "Skipped";
  }
  return failures > 0 ? "Failed" : pending > 0 ? "Pending" : "Delivered";
};

/** How long until a moment, or that it has come: `in 1 m 12 s`, `now`. */
export const countdown = (at: DateTime.Utc, now: DateTime.Utc): string => {
  const left = millisBetween(now, at);
  return left <= 0 ? "now" : `in ${length(left)}`;
};

// A lane.

/** How a lane stands, as the mark beside its name. */
export const laneState = (lane: Lane): StageState =>
  lane.status === "delivered"
    ? "done"
    : lane.status === "failed"
      ? "failed"
      : lane.status === "cancelled"
        ? "idle"
        : "waiting";

/**
 * How a lane stands, in a word beside its destination's name: `Delivered`,
 * `Failed`, `Cancelled`, `Retrying` (`Due` before its first attempt),
 * `Waiting` (for a machine), `Paused`, `Pending`. The drawing says the rest: its attempts,
 * a replay, where it ended.
 */
export const laneWord = (lane: Lane): string => {
  switch (lane.status) {
    case "delivered":
      return "Delivered";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "pending":
      switch (waitingFor(lane)) {
        case "next":
          return lane.attempts === 0 ? "Due" : "Retrying";
        case "machine":
          return "Waiting";
        case "paused":
          return "Paused";
        case "none":
          return "Pending";
      }
  }
};

/**
 * How a lane stands, in the words a screen reader hears with its
 * destination's name: what its word says, and how.
 */
export const laneLine = (lane: Lane): string => {
  const replayed = lane.steps.some((step) => step._tag === "Replayed");
  switch (lane.status) {
    case "delivered":
      return lane.via === "listen"
        ? "Delivered by your machine"
        : replayed
          ? "Delivered after a replay"
          : "Delivered";
    case "failed": {
      const ended = [...lane.steps]
        .reverse()
        .find((step) => step._tag === "Ended");
      return ended?._tag === "Ended" ? endedLine(ended) : "Failed";
    }
    case "cancelled":
      return lane.attempts > 0
        ? `Cancelled after ${unit(lane.attempts, "attempt")}`
        : "Cancelled";
    case "pending":
      switch (waitingFor(lane)) {
        case "next":
          return lane.attempts === 0
            ? "Due"
            : `Retrying · attempt ${lane.attempts + 1} next`;
        case "machine":
          return "Waiting for your machine";
        case "paused":
          return "Paused";
        case "none":
          return "Pending";
      }
  }
};

/** Where a lane's deliveries go, as its name's title says. */
export const laneAddress = (lane: Lane): string =>
  `${lane.via === "listen" ? "dh listen · " : ""}${lane.url.replace(/^https?:\/\//, "")}`;

/** How a lane ended. */
export const endedLine = (
  ended: Extract<Step, { readonly _tag: "Ended" }>,
): string =>
  ended.reason === "attempts"
    ? `Failed after ${unit(ended.attempts, "attempt")}`
    : ended.reason === "noMachineListening"
      ? "Failed: no machine was listening"
      : "Failed: no machine took it within an hour";

/** Why a delivery ended, and what puts it right, in a line. */
export const endedText = (
  ended: Extract<Step, { readonly _tag: "Ended" }>,
): string => {
  switch (ended.reason) {
    case "attempts":
      return "Retries used up";
    case "noMachineListening":
      return "No machine was listening: run dh listen, then replay it.";
    case "machineDidNotTake":
      return "Not taken by the machine listening";
  }
};

/**
 * Why a delivery that ended with no attempt to choose ended, written where
 * it ended: a machine's that no machine took. One that used up its
 * attempts says so in its bars.
 */
export const endedWhy = (
  ended: Extract<Step, { readonly _tag: "Ended" }>,
): string | null => {
  switch (ended.reason) {
    case "attempts":
      return null;
    case "noMachineListening":
      return "No machine was listening";
    case "machineDidNotTake":
      return "No machine took it within an hour";
  }
};

/** A wait, in a few words. */
export const waitLine = (
  wait: Extract<Step, { readonly _tag: "Waited" }>,
  now: DateTime.Utc,
): string => {
  const lasted = millisBetween(wait.from, wait.to ?? now);
  switch (wait.reason) {
    case "retry":
      return `retry after ${length(lasted)}${
        wait.retryAfter === true ? ` · ${askedBy}` : ""
      }`;
    case "machine":
      return `waiting for your machine · ${length(lasted)}`;
    case "paused":
      return `paused · ${length(lasted)}`;
  }
};

/** A replay's mark: `Replayed by Sam`. */
export const replayedLine = (by: string | null, names: Names): string =>
  `Replayed${byWhom(by, names)}`;

/** A cancel's mark: `Cancelled by Ada`. */
export const cancelledLine = (by: string | null, names: Names): string =>
  `Cancelled${byWhom(by, names)}`;

/** A retarget's mark. */
export const retargetedLine = (url: string): string => `Now sent to ${url}`;

/** Attempts folded away from the middle of a long lane. */
export const foldedLine = (attempts: number): string =>
  `${attempts} more ${attempts === 1 ? "attempt" : "attempts"}`;

/**
 * Why a retry waited longer than the schedule: the destination's answer
 * asked, with its `Retry-After` header.
 */
export const askedBy = "as Retry-After asked";

/** The next attempt's countdown, and why it is late, if the answer asked. */
export const nextLine = (next: Next, now: DateTime.Utc): string => {
  const when = countdown(next.at, now);
  const line = when === "now" ? "next attempt due now" : `next attempt ${when}`;
  return next.retryAfter === true ? `${line} · ${askedBy}` : line;
};

// An attempt.

/** What an attempt came to, as the bar says it: `200`, `Timed out`. */
export const outcomeWord = (attempt: Attempt): string => {
  if (attempt.notSent !== undefined) return "Not sent";
  switch (attempt.outcome) {
    case "Responded":
      return String(attempt.status ?? "");
    case "TimedOut":
      return "Timed out";
    case "Unreachable":
      return "Could not connect";
  }
};

/** Whether an attempt succeeded. */
export const succeeded = (attempt: Attempt): boolean =>
  attempt.outcome === "Responded" &&
  attempt.status !== null &&
  attempt.status >= 200 &&
  attempt.status < 300;

/**
 * Whether a delivery's handler has already succeeded, so replaying it
 * runs that handler again: delivered, or a replay of one delivered still
 * under way (or cancelled). One whose latest attempt failed is not, even
 * if an earlier one succeeded: replaying it is the retry it needs.
 */
export const alreadyDelivered = (lane: Lane): boolean =>
  lane.status === "delivered" ||
  (lane.status !== "failed" && attemptsOf(lane).some(succeeded));

/**
 * How many attempts the environment counts for a lane's delivery: what a
 * replay of it is confirmed with. Not how many are drawn (`attempts`): a
 * machine's delivery the sweep gave up has an attempt counted and none
 * drawn. From a server that does not say, the drawn count.
 */
export const attemptCountOf = (lane: Lane): number =>
  lane.attemptCount ?? lane.attempts;

/** What a bar's label says: `503 · 312 ms`, or `Timed out`. */
export const attemptLabel = (attempt: Attempt): string =>
  attempt.outcome === "Responded"
    ? `${outcomeWord(attempt)} · ${length(attempt.durationMillis)}`
    : outcomeWord(attempt);

/**
 * An attempt as a screen reader hears it: `Attempt 2: 500, 1.2 seconds,
 * after a wait of 30 seconds`.
 */
export const attemptSentence = (
  attempt: Attempt,
  waited: number | null,
): string => {
  const outcome =
    attempt.outcome === "Responded"
      ? String(attempt.status ?? "")
      : outcomeWord(attempt).toLowerCase();
  const after =
    waited === null || waited <= 0 ? "" : `, after a wait of ${spoken(waited)}`;
  return `Attempt ${attempt.number}: ${outcome}, ${spoken(attempt.durationMillis)}${after}`;
};

/** A run of attempts drawn as one bar: `Timed out ×5`. */
export const runLabel = (attempts: ReadonlyArray<Attempt>): string => {
  const first = attempts[0];
  return first === undefined ? "" : `${outcomeWord(first)} ×${attempts.length}`;
};

/** A run as a screen reader hears it. */
export const runSentence = (attempts: ReadonlyArray<Attempt>): string => {
  const first = attempts[0];
  const last = attempts.at(-1);
  if (first === undefined || last === undefined) {
    return "";
  }
  const outcome =
    first.outcome === "Responded"
      ? String(first.status ?? "")
      : outcomeWord(first).toLowerCase();
  return `Attempts ${first.number} to ${last.number}: ${outcome}, each`;
};

/** An attempt's step in its lane, with the lane and the wait before it. */
export interface Found {
  readonly lane: Lane;
  readonly attempt: Attempt;
  /** How long it waited after what came before it, if it waited. */
  readonly waited: number | null;
}

/** The attempt with this identifier, wherever it is. */
export const findAttempt = (
  timeline: Timeline,
  attemptId: AttemptId,
): Found | undefined => {
  for (const lane of timeline.lanes) {
    const index = lane.steps.findIndex(
      (step) => step._tag === "Attempt" && step.attemptId === attemptId,
    );
    const step = lane.steps[index];
    if (step?._tag === "Attempt") {
      return { lane, attempt: step, waited: waitBefore(lane.steps, index) };
    }
  }
  return undefined;
};

/**
 * Where an attempt went: as it recorded. An attempt from before that was
 * kept went to the lane's address unless the destination moved after it
 * (a retarget, or attempts folded away, which may hide one): then where
 * it went is not known, and `null`.
 */
export const sentTo = (lane: Lane, attempt: Attempt): string | null => {
  if (attempt.url !== null) {
    return attempt.url;
  }
  const index = lane.steps.findIndex(
    (step) => step._tag === "Attempt" && step.attemptId === attempt.attemptId,
  );
  return lane.steps
    .slice(index + 1)
    .some((step) => step._tag === "Retargeted" || step._tag === "Folded")
    ? null
    : lane.url;
};

/** Where a lane's delivery was sent when it was routed, and whether that is only known as now. */
export interface RoutedTo {
  readonly url: string;
  /** The address it is sent to now, since where it went first is not kept. */
  readonly now: boolean;
}

/**
 * Where a lane's delivery was sent when it was routed: its address, if it
 * never moved; else what its first attempt before a move recorded; else
 * only where it is sent now, said as that. A move is a retarget, or
 * attempts folded away, which may hide one.
 */
export const routedTo = (lane: Lane): RoutedTo => {
  for (const step of lane.steps) {
    if (step._tag === "Retargeted" || step._tag === "Folded") {
      return { url: lane.url, now: true };
    }
    if (step._tag === "Attempt" && step.url !== null) {
      return { url: step.url, now: false };
    }
  }
  return { url: lane.url, now: false };
};

/** How long the wait just before a step lasted, if one came just before. */
export const waitBefore = (
  steps: ReadonlyArray<Step>,
  index: number,
): number | null => {
  const before = steps[index - 1];
  return before?._tag === "Waited" && before.to !== null
    ? millisBetween(before.from, before.to)
    : null;
};

/** The attempts of a lane, in order. */
export const attemptsOf = (lane: Lane): ReadonlyArray<Attempt> =>
  lane.steps.filter((step): step is Attempt => step._tag === "Attempt");

// What is chosen.

/** What a person can choose on the timeline: a stage, or an attempt. */
export type Choice =
  | { readonly _tag: "Step"; readonly step: "verify" | "route" }
  | { readonly _tag: "Attempt"; readonly attemptId: AttemptId };

/**
 * What is shown when the address chooses nothing: the first thing that
 * is wrong (a check that failed, a source routed nowhere, then the last
 * attempt of the first lane whose last attempt failed), or else the last
 * attempt; with no attempt, Verify where it checked, and Route. A lane
 * replayed and delivered since it failed is not wrong: it opens on the
 * attempt that delivered it, its failures still on the lane before it.
 */
export const defaultChoice = (timeline: Timeline): Choice => {
  const verify = verifyOf(timeline);
  if (verify.checks.some(failed)) {
    return { _tag: "Step", step: "verify" };
  }
  const route = routeOf(timeline);
  if (route.state === "idle") {
    return { _tag: "Step", step: "route" };
  }
  for (const lane of timeline.lanes) {
    const last = attemptsOf(lane).at(-1);
    if (last !== undefined && !succeeded(last)) {
      return { _tag: "Attempt", attemptId: last.attemptId };
    }
  }
  const latest = timeline.lanes
    .flatMap(attemptsOf)
    .reduce<Attempt | undefined>(
      (last, attempt) =>
        last === undefined ||
        DateTime.toEpochMillis(attempt.startedAt) >=
          DateTime.toEpochMillis(last.startedAt)
          ? attempt
          : last,
      undefined,
    );
  if (latest !== undefined) {
    return { _tag: "Attempt", attemptId: latest.attemptId };
  }
  return { _tag: "Step", step: verify.state === "idle" ? "route" : "verify" };
};

/**
 * What the address chooses, if anything; else the last attempt of the
 * delivery it follows (the row of Deliveries it was opened from, which
 * opens on it rather than on another destination's failure, or the one
 * just replayed, whose latest outcome stays shown), or Route, where that
 * delivery is named, while it has no attempt; else the default.
 */
export const choiceOf = (
  timeline: Timeline,
  search: {
    readonly step?: "verify" | "route" | undefined;
    readonly attempt?: AttemptId | undefined;
    readonly delivery?: DeliveryId | undefined;
  },
): Choice => {
  if (
    search.attempt !== undefined &&
    findAttempt(timeline, search.attempt) !== undefined
  ) {
    return { _tag: "Attempt", attemptId: search.attempt };
  }
  if (search.step !== undefined) {
    return { _tag: "Step", step: search.step };
  }
  const opened =
    search.delivery === undefined
      ? undefined
      : timeline.lanes.find((lane) => lane.deliveryId === search.delivery);
  if (opened === undefined) {
    return defaultChoice(timeline);
  }
  const last = attemptsOf(opened).at(-1);
  return last === undefined
    ? { _tag: "Step", step: "route" }
    : { _tag: "Attempt", attemptId: last.attemptId };
};

// What we sent.

const secretWords = (lastFour: string, whose: string): string =>
  lastFour === "" ? `${whose} secret` : `${whose} secret ending {${lastFour}}`;

/**
 * A signature, described in lines, never by its value. Who made it and
 * with which secret, the last four set off in braces for the screen to
 * show as code: `Signed with your destination's secret ending {a3f9}`.
 * A second line for each previous secret it was also made with, while a
 * roll overlaps.
 */
export const signerLines = (signer: Signer): ReadonlyArray<string> => {
  switch (signer._tag) {
    case "Ours": {
      const [current, ...previous] = signer.secrets;
      return [
        current === undefined
          ? "Signed with your destination's secret"
          : `Signed with ${secretWords(current.lastFour, "your destination's")}`,
        ...previous.map(
          (secret) =>
            `Also signed with ${secretWords(secret.lastFour, "the previous")} (rolling)`,
        ),
      ];
    }
    case "Fresh": {
      const title = Verdict.schemeTitle(signer.scheme);
      const [current, ...previous] = signer.secrets;
      return [
        current === undefined
          ? `${title} signature made fresh with the source's secret`
          : `${title} signature made fresh with ${secretWords(current.lastFour, "the source's")}`,
        ...previous.map(
          (secret) =>
            `Also made fresh with ${secretWords(secret.lastFour, "the previous")} (rolling)`,
        ),
      ];
    }
    case "Senders":
      return ["The sender's own signature, sent as it came"];
  }
};

/** Every line that describes a signature header. */
export const signatureLines = (
  header: Extract<AddedHeader, { readonly _tag: "Signature" }>,
): ReadonlyArray<string> => header.signers.flatMap(signerLines);

/**
 * What is said before the headers forwarded from the request, as the
 * sender sent them: `Forwarded:`, the names following, or that none were.
 */
export const forwardedLine = (count: number): string =>
  count === 0 ? "Forwarded: none" : "Forwarded:";

/** Why an attempt had no response, in a line. */
export const noResponse = (
  outcome:
    | { readonly _tag: "TimedOut"; readonly afterMillis: number }
    | { readonly _tag: "Unreachable"; readonly reason: string },
): string =>
  outcome._tag === "TimedOut"
    ? `Timed out after ${length(outcome.afterMillis)}`
    : outcome.reason.startsWith(notSentPrefix)
      ? `Nothing was sent: ${outcome.reason.slice(notSentPrefix.length)}`
      : `No response: it could not connect. ${outcome.reason}`;
