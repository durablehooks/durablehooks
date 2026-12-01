/**
 * What counts as an error in another Worker, and what of it is kept
 * (docs/notices.md, "Errors"): pure rules over one invocation of a Worker,
 * as the notifier's tail handler reads it from Cloudflare's trace
 * (`apps/notifier/src/Tail.ts`).
 *
 * The notifier is the Tail Worker of every other Worker, so it is invoked
 * after every invocation of each. Nearly all of them are fine, and
 * `errorOf` says so from the trace alone: no I/O, no allocation beyond a
 * few strings, and `null`.
 *
 * **What is an error.** An invocation that did not end `ok` (an uncaught
 * exception, CPU or memory exceeded, and the rest), any exception the
 * trace carries, a fetch answered with a 5xx (a 503 too: an object or the
 * control database could not be reached), and a line logged at error
 * level, by `console.error` or by Effect's `logError` (which our Workers
 * write through `console.log`, so the level is read from the line).
 *
 * **What is not.** An invocation the client gave up on (`canceled`, or the
 * response stream disconnected): the client's doing, not ours. A 4xx: the
 * caller's mistake, answered as designed. A warning. And a destination
 * answering 5xx or timing out: that is a failed attempt, recorded, and
 * retried, which is the product working. The dispatcher and the object
 * record such an attempt and log nothing at error level for it.
 *
 * **What is kept.** Only what `ErrorSample` holds: the Worker, the kind of
 * error, where it happened (a request's method and path with its query
 * removed; a call's, a queue's or a cron trigger's name), and the first
 * line of the exception's or the log's message, cut short (`clean`): every
 * URL in it reduced to its host, a JSON object in it (which only a body
 * or a header would be) masked whole, and anything shaped like a
 * credential masked. Never a header, a body, or the rest of a log. Our
 * Workers log no tenant's data; the cleaning is there for the line that
 * does by mistake, and for what a library writes.
 *
 * One invocation is one error, however many ways it failed: its exception
 * if it threw, else its first error-level line, and its kind from how it
 * ended. So "214 times" counts invocations.
 */
import { Schema } from "effect";

/** What an invocation was started by, as the trace says. */
export const Trigger = Schema.Union([
  Schema.TaggedStruct("Fetch", {
    method: Schema.String,
    url: Schema.String,
    /** The response's status, or null when there was none. */
    status: Schema.NullOr(Schema.Number),
  }),
  Schema.TaggedStruct("Rpc", { method: Schema.String }),
  Schema.TaggedStruct("Scheduled", { cron: Schema.String }),
  Schema.TaggedStruct("Queue", { queue: Schema.String }),
  Schema.TaggedStruct("Alarm", {}),
  Schema.TaggedStruct("WebSocket", { event: Schema.String }),
  Schema.TaggedStruct("Other", {}),
]);
export type Trigger = typeof Trigger.Type;

/** A line the invocation logged: its level and what was passed to `console`. */
export const TraceLine = Schema.Struct({
  level: Schema.String,
  message: Schema.Unknown,
});
export type TraceLine = typeof TraceLine.Type;

/** An exception the invocation threw. */
export const TraceException = Schema.Struct({
  name: Schema.String,
  message: Schema.String,
});
export type TraceException = typeof TraceException.Type;

/**
 * One invocation of another Worker, as the notifier reads it from the
 * trace: only these fields are ever read from it. Built by hand from
 * Cloudflare's `TraceItem` and never decoded: it is read after every
 * invocation of every Worker.
 */
export const Invocation = Schema.Struct({
  scriptName: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  trigger: Trigger,
  exceptions: Schema.Array(TraceException),
  logs: Schema.Array(TraceLine),
});
export type Invocation = typeof Invocation.Type;

/**
 * One error, as it is kept and posted: nothing of a tenant's, only where
 * and what (this file's comment).
 */
export class ErrorSample extends Schema.Class<ErrorSample>(
  "@durablehooks/notices/ErrorSample",
)({
  /** The Worker, by the name the stack gave it (`api`), or its script's. */
  worker: Schema.NonEmptyString,
  /** `HTTP 503`, `exception`, `exceededCpu`, `error logged`. */
  kind: Schema.NonEmptyString,
  /** `POST /v1/...`, `call claimDelivery`, `queue ...`, or null. */
  where: Schema.NullOr(Schema.String),
  /** The message's first line, cleaned, or null when there was none. */
  message: Schema.NullOr(Schema.String),
}) {}

/** The longest message kept. */
export const messageLength = 200;

/** The longest path kept. */
export const pathLength = 120;

/** How an invocation ended when it is not an error in itself. */
const quietOutcomes: ReadonlySet<string> = new Set([
  "ok",
  "canceled",
  "responseStreamDisconnected",
]);

/** Colours and console styling, which a log line may carry. */
// The escape that starts a terminal colour is the control character sought.
// eslint-disable-next-line no-control-regex
const styling = /\u001b\[[0-9;]*m|%c/g;

/** Text cut to `length`, with an ellipsis when it was longer. */
const cutTo = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;

/** The first line of a text that is not blank, trimmed. */
const firstLineOf = (text: string): string => {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
};

/** An identifier of ours: a prefix and a ULID (`env_01JDK3V8...`). */
const prefixedId = /^[a-z]{2,12}_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * Masks what may be a credential in a piece of text (a message or a
 * path): an API key's secret, a bearer or basic credential, a value given
 * to a name like `token` or `password`, a JWT, and any long run of hex or
 * base64. Our own identifiers (`env_01JDK...`) are kept: they are not
 * secrets, and they say what failed.
 */
export const maskSecrets = (text: string): string =>
  text
    .replace(/\b(Bearer|Basic)\s+[^\s,;"'()]+/gi, "$1 …")
    .replace(
      /\b(token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|authorization|auth|cookie|session(?:[_-]?id)?|signature|sig|key)\b(["']?\s*[:=]\s*["']?)[^\s"'&,;()]+/gi,
      "$1$2…",
    )
    .replace(/\bdh_[A-Za-z0-9_-]+/g, "dh_…")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, "…")
    .replace(/[A-Za-z0-9+/_-]{20,}={0,2}/g, (run) => {
      if (prefixedId.test(run)) return run;
      // A path's segments are looked at one by one: a long path is not a
      // secret, but a long segment of one may be.
      if (run.includes("/")) {
        return run
          .split("/")
          .map((part) => (looksSecret(part) ? "…" : part))
          .join("/");
      }
      return looksSecret(run) ? "…" : run;
    });

/**
 * Whether a run of characters is shaped like a secret: long, and mixing
 * letters and digits as random text does. A long word, or a long number,
 * is not.
 */
const looksSecret = (run: string): boolean =>
  run.length >= 20 &&
  !prefixedId.test(run) &&
  /[0-9]/.test(run) &&
  /[A-Za-z]/.test(run);

/** Every URL in a text, reduced to its host. */
const hostsOnly = (text: string): string =>
  text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()[\]{}]+/gi, (url) => {
    try {
      const host = new URL(url).hostname;
      return host === "" ? "a URL" : host;
    } catch {
      return "a URL";
    }
  });

/** A query string after a path in a text: removed, as a URL's is. */
const noQueries = (text: string): string =>
  text.replace(/(\/[^\s?#]*)\?[^\s]*/g, "$1").replace(/\?[^\s=?]+=[^\s]*/g, "");

/** A quoted name and its colon: what makes a brace a JSON object's. */
const quotedName = /"[^"]*"\s*:/;

/**
 * A JSON object in a text, with a quoted name in it: what a body or a
 * set of headers looks like when a careless line writes one. Masked from
 * the first brace with a quoted name after it to the last brace of the
 * line, whatever is between, so a brace inside one of its strings, or a
 * nested object, cannot end it early. If a quote follows that last brace,
 * the object may have been cut off inside a string, and the rest of the
 * line goes too. Braces with no quoted name after them are kept.
 */
const noJson = (text: string): string => {
  const start = text.indexOf("{");
  if (start === -1 || !quotedName.test(text.slice(start))) {
    return text;
  }
  const end = text.lastIndexOf("}");
  const rest = end > start ? text.slice(end + 1) : "";
  return `${text.slice(0, start)}{…}${rest.includes('"') || end <= start ? "" : rest}`;
};

/**
 * A message as it may be kept: its first line, styling removed, URLs as
 * their hosts, queries removed, JSON objects and credentials masked,
 * spaces collapsed, cut to `messageLength`. Null when nothing is left.
 */
export const clean = (text: string): string | null => {
  const line = firstLineOf(text.replace(styling, ""));
  const cleaned = maskSecrets(noJson(noQueries(hostsOnly(line))))
    .replace(/\s+/g, " ")
    .trim();
  return cleaned === "" ? null : cutTo(cleaned, messageLength);
};

/**
 * A request's method and path, as it may be kept: no query, no fragment,
 * a segment shaped like a credential masked, cut to `pathLength`. An
 * ingest path (`/in/<slug>/<source>`) is kept whole: slugs are not
 * private.
 */
export const requestWhere = (method: string, url: string): string => {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0] ?? "";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
      path = "";
    }
  }
  const masked = maskSecrets(path);
  return cutTo(masked === "" ? method : `${method} ${masked}`, pathLength);
};

/** Where an invocation happened, in a few words, or null. */
export const whereOf = (trigger: Trigger): string | null => {
  switch (trigger._tag) {
    case "Fetch":
      return requestWhere(trigger.method, trigger.url);
    case "Rpc":
      return `call ${cutTo(trigger.method, 60)}`;
    case "Scheduled":
      return `cron ${cutTo(trigger.cron, 60)}`;
    case "Queue":
      return `queue ${cutTo(trigger.queue, 60)}`;
    case "Alarm":
      return "alarm";
    case "WebSocket":
      return `websocket ${cutTo(trigger.event, 30)}`;
    case "Other":
      return null;
  }
};

/**
 * The text of a logged line: its first argument, if it is text, or an
 * error's name and message, if it is an error. Anything else (a number,
 * an object) has no text worth keeping.
 */
const textOf = (message: unknown): string | null => {
  const first: unknown = Array.isArray(message) ? message[0] : message;
  if (typeof first === "string") return first;
  if (
    typeof first === "object" &&
    first !== null &&
    "message" in first &&
    typeof first.message === "string"
  ) {
    const name =
      "name" in first && typeof first.name === "string" ? first.name : "Error";
    return `${name}: ${first.message}`;
  }
  return null;
};

/**
 * The first line of a log written by Effect's logger: `[time] LEVEL (#n)
 * spans: message`, with the styling a browser console would show already
 * removed. The level and the message are captured.
 */
const effectHeader =
  /^\[[^\]]*\]\s+(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b[^:]*:\s?(.*)$/;

/**
 * Whether a line is one of the lines Effect's logger writes after its
 * first: an annotation (`durablehooks.notice.key:`, its value apart).
 */
const isAnnotation = (line: string): boolean => /^[\w.-]+:$/.test(line);

/** A log line's first line of text, without styling, or "". */
const lineOf = (log: TraceLine): string => {
  const text = textOf(log.message);
  return text === null ? "" : firstLineOf(text.replace(styling, ""));
};

/**
 * The message of the first line logged at error level, with what caused
 * it when Effect's logger wrote that on the next line, or null when none
 * was.
 */
export const errorLogOf = (logs: ReadonlyArray<TraceLine>): string | null => {
  for (let index = 0; index < logs.length; index++) {
    const log = logs[index];
    if (log === undefined) continue;
    const isConsoleError = log.level === "error" || log.level === "fatal";
    // Most lines are neither: read no further than the level when it says
    // nothing, and only look inside a line that could be Effect's.
    const text = lineOf(log);
    const header = effectHeader.exec(text);
    if (header === null) {
      if (isConsoleError && text !== "") return text;
      continue;
    }
    const level = header[1];
    if (level !== "ERROR" && level !== "FATAL") continue;
    const said = (header[2] ?? "").trim();
    // The cause, which Effect's logger writes as the next line.
    for (let next = index + 1; next < logs.length; next++) {
      const following = logs[next];
      if (following === undefined) break;
      const line = lineOf(following);
      if (line === "") continue;
      if (effectHeader.test(line) || isAnnotation(line)) break;
      return said === "" ? line : `${said}: ${line}`;
    }
    return said === "" ? "error logged" : said;
  }
  return null;
};

/**
 * The error an invocation was, cleaned, or null when it was not one: the
 * filter of this file's comment. `workerOf` names the Worker from the
 * trace's script name.
 */
export const errorOf = (
  invocation: Invocation,
  workerOf: (scriptName: string | null) => string,
): ErrorSample | null => {
  const { trigger } = invocation;
  const status = trigger._tag === "Fetch" ? trigger.status : null;
  const failedOutcome = !quietOutcomes.has(invocation.outcome);
  const failedStatus = status !== null && status >= 500;
  const exception = invocation.exceptions[0];
  // The logs are read only when nothing cheaper has already said what
  // this is: most invocations end here, with no error at all.
  const logged = exception === undefined ? errorLogOf(invocation.logs) : null;
  if (
    !failedOutcome &&
    !failedStatus &&
    exception === undefined &&
    logged === null
  ) {
    return null;
  }
  const kind = failedOutcome
    ? cutTo(invocation.outcome, 40)
    : failedStatus
      ? `HTTP ${status}`
      : exception !== undefined
        ? "exception"
        : "error logged";
  const message =
    exception !== undefined
      ? clean(
          exception.message === ""
            ? exception.name
            : `${exception.name}: ${exception.message}`,
        )
      : logged === null
        ? null
        : clean(logged);
  return new ErrorSample({
    worker: workerOf(invocation.scriptName),
    kind: kind === "" ? "unknown" : kind,
    where: whereOf(trigger),
    message,
  });
};
