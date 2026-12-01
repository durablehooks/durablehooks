/**
 * What Acme says in Slack, as data, and its words.
 *
 * Acme is outside the service, which is why it, and not the service's own
 * notifier, says the service is doing wrong: if the service is down, its
 * notifier may be too. Four things, each on a change of state
 * (`Troubles.ts`, `Reach.ts`):
 *
 * - `Wrong`: events came out wrong, with something new to say of them;
 * - `Down`: a part of the service could not be reached several times in a
 *   row (by ticks and runs, `Reach.ts`);
 * - `Back`: it can be again;
 * - `Recovered`: a scenario that went wrong has been right for an hour.
 *
 * The sentences of a wrong event are the canary's own, as the report shows
 * them: its scenario's `expects` and its finding. Nothing here carries a
 * key, a token, a signing secret or an address: only scenario names,
 * findings, counts and times. Slack reads `&`, `<` and `>` as markup, so
 * every text not written here is escaped.
 *
 * Every text not written here is also held to a length of its own
 * (`nameLength`, `sentenceLength`), so one scenario's part of a message
 * always fits in `maxLength`, and `Telling.ts` can list fewer scenarios
 * until the whole message does: a message is never cut, so nothing kept
 * as said went unsaid.
 */
import { DateTime } from "effect";
import type { ReachChange } from "./Reach.ts";
import type { Recovered, WrongTelling } from "./Troubles.ts";

export type Wrong = NonNullable<WrongTelling["say"]>;
export type Down = Extract<ReachChange, { _tag: "Down" }>;
export type Back = Extract<ReachChange, { _tag: "Back" }>;

export type Notice =
  | Wrong
  | { readonly _tag: "Down"; readonly parts: ReadonlyArray<Down> }
  | { readonly _tag: "Back"; readonly parts: ReadonlyArray<Back> }
  | {
      readonly _tag: "Recovered";
      readonly at: DateTime.Utc;
      readonly scenarios: ReadonlyArray<Recovered>;
    };

/** A message as an incoming webhook takes it: its text is all of it. */
export interface SlackText {
  readonly text: string;
}

/** The most of a message Slack is sent. */
export const maxLength = 3000;

/** The most of a scenario's name a message says, escaped. */
export const nameLength = 60;

/** The most of a scenario's sentence, or a finding, a message says, escaped. */
export const sentenceLength = 200;

/** Text not written here, made safe for Slack's markup. */
export const escape = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Text not written here, escaped and held to `length`, with an ellipsis
 * when cut: cut before it is escaped, so no escape is cut in two.
 */
export const within = (text: string, length: number): string => {
  const escaped = escape(text);
  if (escaped.length <= length) {
    return escaped;
  }
  let kept = "";
  for (const char of text) {
    const next = escape(char);
    if (kept.length + next.length > length - 1) {
      break;
    }
    kept += next;
  }
  return `${kept}…`;
};

/** A moment as Slack is told it: `2026-12-01 10:04 UTC`. */
export const time = (at: DateTime.Utc): string =>
  `${DateTime.formatIso(at).slice(0, 16).replace("T", " ")} UTC`;

/** A moment's time of day alone, `10:04 UTC`, for a second moment the same day. */
const clock = (at: DateTime.Utc): string =>
  `${DateTime.formatIso(at).slice(11, 16)} UTC`;

/** The later of two moments, said briefly when it is the same day as the first. */
const after = (first: DateTime.Utc, then: DateTime.Utc): string =>
  DateTime.formatIso(first).slice(0, 10) ===
  DateTime.formatIso(then).slice(0, 10)
    ? clock(then)
    : time(then);

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/** A span of time, in minutes, or hours and minutes. */
export const span = (from: DateTime.Utc, until: DateTime.Utc): string => {
  const minutes = Math.max(
    0,
    Math.round(
      (DateTime.toEpochMillis(until) - DateTime.toEpochMillis(from)) / 60_000,
    ),
  );
  if (minutes < 120) {
    return plural(minutes, "minute");
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? plural(hours, "hour")
    : `${plural(hours, "hour")} ${plural(rest, "minute")}`;
};

const partName = (part: Down["part"]): string =>
  part === "ingest" ? "ingest" : "the API";

const cut = (text: string): string =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;

const wrong = (notice: Wrong): string => {
  const count = notice.scenarios.reduce((sum, item) => sum + item.count, 0);
  const sent =
    DateTime.toEpochMillis(notice.sentFrom) ===
    DateTime.toEpochMillis(notice.sentUntil)
      ? `sent ${time(notice.sentFrom)}`
      : `sent ${time(notice.sentFrom)} to ${after(notice.sentFrom, notice.sentUntil)}`;
  const lines = [
    `*Acme: ${plural(count, "event")} came out wrong*, checked by ${time(notice.at)} (${sent})`,
  ];
  for (const item of notice.scenarios) {
    const why = item.first ? "" : ", a new finding";
    lines.push(
      `• *${within(item.scenario, nameLength)}*, ${plural(item.count, "event")}${why}. It expects: ${within(item.expects, sentenceLength)}`,
    );
    for (const finding of item.findings) {
      lines.push(
        `    – ${within(finding.finding, sentenceLength)} (${finding.count.toLocaleString("en-US")})`,
      );
    }
    if (item.moreFindings > 0) {
      lines.push(`    – and ${plural(item.moreFindings, "other finding")}`);
    }
  }
  if (notice.alsoCounted > 0) {
    lines.push(
      `And ${plural(notice.alsoCounted, "more wrong event")} of scenarios already said to be wrong.`,
    );
  }
  lines.push("Each is on the control plane's Canary tab.");
  return lines.join("\n");
};

const down = (parts: ReadonlyArray<Down>): string => {
  const lines = ["*Acme cannot reach the service*"];
  for (const part of parts) {
    lines.push(
      `• ${partName(part.part)}: every call failed, ${plural(part.times, "time")} in a row since ${time(part.since)} (last: ${escape(part.detail)})`,
    );
  }
  return lines.join("\n");
};

const back = (parts: ReadonlyArray<Back>): string => {
  const lines = ["*Acme reaches the service again*"];
  for (const part of parts) {
    lines.push(
      part.since === null
        ? `• ${partName(part.part)}: at ${time(part.at)}`
        : `• ${partName(part.part)}: at ${time(part.at)}, after ${span(part.since, part.at)} (from ${time(part.since)})`,
    );
  }
  return lines.join("\n");
};

const recoveredText = (
  at: DateTime.Utc,
  scenarios: ReadonlyArray<Recovered>,
): string => {
  const [only] = scenarios;
  const lines = [
    scenarios.length === 1 && only !== undefined
      ? `*Acme: ${within(only.scenario, nameLength)} is right again*, at ${time(at)}`
      : `*Acme: ${plural(scenarios.length, "scenario")} are right again*, at ${time(at)}`,
  ];
  for (const item of scenarios) {
    const quiet =
      item.lastWrongAt === null
        ? "none of its events has come out wrong for an hour"
        : `none of its events has come out wrong since ${time(item.lastWrongAt)}`;
    const trouble =
      item.since === null
        ? ""
        : `; ${plural(item.wrongs, "event")} came out wrong from ${time(item.since)}`;
    lines.push(
      `• ${within(item.scenario, nameLength)}: ${quiet}, and at least one event sent since came out right${trouble}`,
    );
  }
  return lines.join("\n");
};

/** What a notice says. */
export const textOf = (notice: Notice): SlackText => {
  switch (notice._tag) {
    // Never cut: `Telling.ts` lists fewer scenarios until it fits.
    case "Wrong":
      return { text: wrong(notice) };
    case "Down":
      return { text: cut(down(notice.parts)) };
    case "Back":
      return { text: cut(back(notice.parts)) };
    case "Recovered":
      return { text: cut(recoveredText(notice.at, notice.scenarios)) };
  }
};
