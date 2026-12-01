/**
 * The canary's report: what a canary says to the control plane that reads
 * it, and the API it says it through.
 *
 * A canary is a customer of the hosted service that knows what it sent, so
 * it can say whether the service did the right thing with each event. Ours
 * is Acme (`acme/`), deployed on its own, in another account. It serves
 * `CanaryApi`; the admin Worker calls it with a client derived from the same
 * definition and passes what it reads on to the control plane's Canary
 * screens (`CanaryGroup` in `AdminApi.ts`).
 *
 * A canary sends nothing on its own: each event is sent because someone
 * asked for it (`POST /runs`), a round of every scenario or a few of them,
 * so the service is spent on only as many events as someone wants judged.
 * What it does on its own is check what it sent, as answers arrive.
 *
 * The two ends are deployed apart, so one can be ahead of the other. Two
 * rules keep that harmless:
 *
 * - **Only ever add.** A field is never removed, renamed or given another
 *   meaning, and a new one is optional or nullable for its reader. A reader
 *   ignores what it does not know.
 * - **Say it in words.** What was expected, what was seen and what went
 *   wrong are sentences the canary writes, with the moments beside them as
 *   times. A new scenario or a new kind of check is then a change to the
 *   canary alone: the control plane shows it without knowing it.
 *
 * This module imports only `effect`, and it is the one thing of ours a
 * canary imports: everything else it does to the service, it does as any
 * customer would, over HTTP.
 *
 * Nothing here is a tenant's data. Every event is one the canary made up
 * and sent itself. It still never carries a body or a header's value: a
 * report is read by operators, and they are shown neither anywhere else.
 */
import { Context, DateTime, Duration, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  OpenApi,
} from "effect/http-api";

/** The largest page of events a canary returns, whatever is asked for. */
export const maxEventPageSize = 100;

/** The page of events when a caller does not ask for a size. */
export const defaultEventPageSize = 25;

/**
 * Names one event a canary sent. It is put in a URL's path on its way to
 * the canary, so it is only ever letters, digits, `_` and `-`. Later
 * events sort after earlier ones, so a list pages by it.
 */
export const CanaryEventId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/),
).pipe(Schema.brand("CanaryEventId"));
export type CanaryEventId = typeof CanaryEventId.Type;

/**
 * Where a check stands. `open` until the event's deadline has passed or
 * everything expected has been seen; then `right` or `wrong`. `wrong` is
 * for good. A `right` event is opened again if anything arrives for it
 * later, so that it can be judged, and may then come out `wrong`.
 */
export const CanaryVerdict = Schema.Literals(["open", "right", "wrong"]);
export type CanaryVerdict = typeof CanaryVerdict.Type;

/** Counts of events by where their checks stand. */
const counts = {
  sent: Schema.Int,
  right: Schema.Int,
  open: Schema.Int,
  wrong: Schema.Int,
};

/** One hour of a scenario: the events sent in it, as they stand now. */
export class CanaryHour extends Schema.Class<CanaryHour>(
  "@durablehooks/api/CanaryHour",
)({
  /** The start of the hour. */
  from: Schema.DateTimeUtc,
  ...counts,
}) {}

/**
 * One scenario: a kind of event the canary sends, and what must happen to
 * each.
 */
export class CanaryScenario extends Schema.Class<CanaryScenario>(
  "@durablehooks/api/CanaryScenario",
)({
  /** Short and stable: `steady`, `retry`. It narrows the list of events. */
  name: Schema.String,
  /** What must happen to each of its events, in one sentence. */
  expects: Schema.String,
  /** Over the report's window. */
  ...counts,
  /** Each hour of the window, oldest first; the last is still under way. */
  hours: Schema.Array(CanaryHour),
}) {}

/** What the canary is a customer of. */
export class CanaryTarget extends Schema.Class<CanaryTarget>(
  "@durablehooks/api/CanaryTarget",
)({
  /** The API it reads, as an origin. */
  api: Schema.String,
  /**
   * The environment it sends to, by identifier, as the API names it. A
   * string here, not an `EnvironmentId`: a canary is told it, and a wrong
   * one is something for the report to show, not a reason to refuse it.
   */
  environmentId: Schema.String,
}) {}

/** The canary's standing: every scenario, over the window. */
export class CanaryReport extends Schema.Class<CanaryReport>(
  "@durablehooks/api/CanaryReport",
)({
  generatedAt: Schema.DateTimeUtc,
  target: CanaryTarget,
  /**
   * The window the counts cover: the last 24 hours by the clock, from the
   * start of the hour 23 before the one `until` is in, so it is exactly
   * the 24 `hours` each scenario lists.
   */
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * When the canary last sent, and last checked; `null` if it never has.
   * It sends only when asked to (`POST /runs`), so a `lastSentAt` long ago
   * is a canary nobody has asked; it checks every minute, so an old
   * `lastCheckedAt` is a canary that has stopped, which says nothing is
   * wrong: a reader shows how old these are.
   */
  lastSentAt: Schema.NullOr(Schema.DateTimeUtc),
  lastCheckedAt: Schema.NullOr(Schema.DateTimeUtc),
  /** Over every scenario. */
  ...counts,
  /**
   * How long a first attempt took to arrive after the event was sent, over
   * the window; `null` if none arrived.
   */
  firstAttemptMillis: Schema.NullOr(
    Schema.Struct({ median: Schema.Int, p99: Schema.Int }),
  ),
  /**
   * Attempts that arrived more than once. Delivery is at least once, so a
   * repeat is counted, never wrong.
   */
  repeats: Schema.Int,
  /** In the order the canary lists them. */
  scenarios: Schema.Array(CanaryScenario),
}) {}

/**
 * How long a canary may go without checking before its report is
 * doubted. It checks every minute, whether or not anything is open, so
 * five is several missed in a row. A canary that has stopped finds nothing
 * wrong, so its readers say so: the control plane's Canary screen above
 * everything, and the notifier, as an alert (docs/notices.md). One rule,
 * here, for both.
 */
export const quietLimit = Duration.minutes(5);

/**
 * Whether a moment a canary reports is too long ago to trust the report:
 * more than `quietLimit` before `now`, or never.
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

/** One event, as a list shows it. */
export class CanaryEventSummary extends Schema.Class<CanaryEventSummary>(
  "@durablehooks/api/CanaryEventSummary",
)({
  id: CanaryEventId,
  scenario: Schema.String,
  sentAt: Schema.DateTimeUtc,
  verdict: CanaryVerdict,
  /** What is wrong, in one sentence; `null` unless something is. */
  finding: Schema.NullOr(Schema.String),
}) {}

/** A page of events, newest first. */
export class CanaryEventPage extends Schema.Class<CanaryEventPage>(
  "@durablehooks/api/CanaryEventPage",
)({
  events: Schema.Array(CanaryEventSummary),
  /** Pass as `before` for the next page; `null` on the last. */
  next: Schema.NullOr(CanaryEventId),
}) {}

/**
 * One thing that must be true of an event, with the three accounts of it:
 * what was expected, what the canary saw for itself, and what the service's
 * API says happened.
 */
export class CanaryStep extends Schema.Class<CanaryStep>(
  "@durablehooks/api/CanaryStep",
)({
  /** `Sent`, `Routed`, `Attempt 2`, `Settled`, `Intact`. */
  name: Schema.String,
  /** The destination it is about; `null` when it is about the whole event. */
  destination: Schema.NullOr(Schema.String),
  /** What must happen. */
  expected: Schema.String,
  /** The window it must happen in, where there is one. */
  expectedFrom: Schema.NullOr(Schema.DateTimeUtc),
  expectedBy: Schema.NullOr(Schema.DateTimeUtc),
  /** What the canary saw; `null` if nothing yet, or nothing to see. */
  saw: Schema.NullOr(Schema.String),
  sawAt: Schema.NullOr(Schema.DateTimeUtc),
  /** What the service's API says; `null` if not read, or nothing to say. */
  said: Schema.NullOr(Schema.String),
  verdict: CanaryVerdict,
  /** What is wrong with it, briefly: `94 s late`. `null` unless wrong. */
  finding: Schema.NullOr(Schema.String),
}) {}

/** One event, with every step of its check. */
export class CanaryEvent extends Schema.Class<CanaryEvent>(
  "@durablehooks/api/CanaryEvent",
)({
  id: CanaryEventId,
  scenario: Schema.String,
  /** What must happen to an event of its scenario, as it was when sent. */
  expects: Schema.String,
  sentAt: Schema.DateTimeUtc,
  /** The source it was sent to. */
  source: Schema.String,
  /**
   * The request the service made of it, as ingest answered; `null` if
   * ingest did not accept it. A string, as `CanaryTarget.environmentId` is.
   */
  requestId: Schema.NullOr(Schema.String),
  /** When its checks close, whatever has or has not happened. */
  deadline: Schema.DateTimeUtc,
  /** When it was last checked; `null` if not yet. */
  checkedAt: Schema.NullOr(Schema.DateTimeUtc),
  verdict: CanaryVerdict,
  finding: Schema.NullOr(Schema.String),
  /** In the order they should happen. */
  steps: Schema.Array(CanaryStep),
}) {}

/** The request does not carry the canary's token. */
export class CanaryUnauthorized extends Schema.TaggedError<CanaryUnauthorized>()(
  "CanaryUnauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

/** The canary sent no event with that identifier, or no longer keeps it. */
export class CanaryEventNotFound extends Schema.TaggedError<CanaryEventNotFound>()(
  "CanaryEventNotFound",
  { eventId: CanaryEventId },
  { httpApiStatus: 404 },
) {}

/** The canary's own store could not answer right now. */
export class CanaryUnavailable extends Schema.TaggedError<CanaryUnavailable>()(
  "CanaryUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

/**
 * A run named a scenario the canary does not have. Nothing was sent: a
 * run sends all of what it was asked for that it can, or refuses it whole
 * when it was asked for something it does not know.
 */
export class CanaryUnknownScenario extends Schema.TaggedError<CanaryUnknownScenario>()(
  "CanaryUnknownScenario",
  {
    /** The names it does not have, as they were asked for. */
    scenarios: Schema.Array(Schema.String),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}

/**
 * A run sent nothing, for a reason of the canary's own, in its own
 * sentence: it could not confirm its routing in the service, learn where
 * to send, or sign what it sends, or every scenario asked for is one it
 * does not send to this service yet. This says nothing about the service
 * except what the sentence says.
 */
export class CanaryCannotSend extends Schema.TaggedError<CanaryCannotSend>()(
  "CanaryCannotSend",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** Whoever holds the canary's token: the one caller it has. */
export class CanaryReader extends Context.Service<
  CanaryReader,
  { readonly authorized: true }
>()("@durablehooks/api/CanaryReader") {}

/**
 * Every endpoint of a canary is behind this: the token it was deployed
 * with, as a bearer token, compared in constant time.
 */
export class CanaryAuthentication extends HttpApiMiddleware.Service<
  CanaryAuthentication,
  { provides: CanaryReader }
>()("@durablehooks/api/CanaryAuthentication", {
  error: [CanaryUnauthorized],
}) {}

/** A page size as it arrives in a query string. */
const EventPageSize = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: maxEventPageSize }),
);

/** What narrows a list of events, as it arrives in a query string. */
export const eventsQuery = {
  limit: Schema.optional(EventPageSize),
  before: Schema.optional(CanaryEventId),
  /** A scenario's name. One the canary does not have matches nothing. */
  scenario: Schema.optional(Schema.String),
  verdict: Schema.optional(CanaryVerdict),
};

/**
 * What a run is asked to send: the scenarios by name, one event of each.
 * Absent or empty, one event of every scenario the canary has: a round.
 * A name given twice is sent once.
 */
export const CanaryRunRequest = Schema.Struct({
  scenarios: Schema.optional(Schema.Array(Schema.String)),
});
export type CanaryRunRequest = typeof CanaryRunRequest.Type;

/** One event a run sent, to be found in the list of events by its `id`. */
export class CanaryRunEvent extends Schema.Class<CanaryRunEvent>(
  "@durablehooks/api/CanaryRunEvent",
)({
  id: CanaryEventId,
  scenario: Schema.String,
}) {}

/**
 * What a run sent. Each event is kept and checked as every event is, and
 * shows in the report and the list of events from now on, open until its
 * check closes.
 */
export class CanaryRun extends Schema.Class<CanaryRun>(
  "@durablehooks/api/CanaryRun",
)({
  /** When the run sent them: each event's `sentAt`. */
  sentAt: Schema.DateTimeUtc,
  /** In the order the canary lists its scenarios; never empty. */
  events: Schema.Array(CanaryRunEvent),
  /**
   * What was asked for and not sent, and why, in one sentence; `null`
   * when everything asked for was sent.
   */
  unsent: Schema.NullOr(Schema.String),
}) {}

const summary = (text: string) => OpenApi.annotations({ summary: text });

export class CanaryReportGroup extends HttpApiGroup.make("report")
  .add(
    HttpApiEndpoint.get("get", "/report", {
      success: CanaryReport,
      error: [CanaryUnavailable],
    }).annotateMerge(
      summary("Say how every scenario stands over the last 24 hours"),
    ),
    HttpApiEndpoint.get("events", "/events", {
      query: eventsQuery,
      success: CanaryEventPage,
      error: [CanaryUnavailable],
    }).annotateMerge(summary("List the events sent, newest first")),
    HttpApiEndpoint.get("event", "/events/:eventId", {
      params: { eventId: CanaryEventId },
      success: CanaryEvent,
      error: [CanaryEventNotFound, CanaryUnavailable],
    }).annotateMerge(
      summary(
        "Show one event: what was expected, what arrived, and what the service says",
      ),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Report",
      description: "What the canary sent, and whether the service did right.",
    }),
  ) {}

export class CanaryRunsGroup extends HttpApiGroup.make("runs")
  .add(
    HttpApiEndpoint.post("fire", "/runs", {
      payload: CanaryRunRequest,
      success: CanaryRun,
      error: [CanaryUnknownScenario, CanaryCannotSend, CanaryUnavailable],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Send one event of each scenario asked for, now",
        description:
          "Nothing else makes the canary send. The routing its scenarios need is confirmed first, and an event is sent only once, whatever becomes of the answer.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Runs",
      description: "Sending events on request, to be checked as they arrive.",
    }),
  ) {}

// `middleware` covers only the groups added before it, so it comes last.
export class CanaryApi extends HttpApi.make("durablehooks-canary")
  .add(CanaryReportGroup)
  .add(CanaryRunsGroup)
  .middleware(CanaryAuthentication)
  .annotateMerge(OpenApi.annotations({ title: "Durablehooks canary" })) {}
