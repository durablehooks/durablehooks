/**
 * The Canary screen: a status page for the service, as one customer that
 * knows what it sent sees it. It reads top to bottom as an operator asks:
 * is anything wrong, and is the canary itself still running; how many
 * events, and how fast; which scenarios, hour by hour; and then the events
 * themselves, by default the wrong ones, each opening its steps.
 *
 * The canary sends only when it is run, from here: "Run every scenario"
 * sends one event of each, and "Send one" on a scenario's row one of that
 * scenario. What was sent is said under the title, each event linked to its
 * own screen. A run is in the operator log, as everything an operator does
 * is, and is the one action of the control plane asked for with no
 * question first (no `ReasonDialog`, no reason): it only sends webhooks
 * into the canary's own environment, and changes nothing of a tenant's.
 *
 * A canary that has stopped checks nothing, and so finds nothing wrong:
 * the screen says so above everything when it has not checked for five
 * minutes, since until it does what it says is not current. When it last
 * sent says nothing of that: a canary nobody has run sends nothing.
 *
 * A deployment without a canary is told what one is and how to give it
 * one; the list is then not asked for, and there is nothing to run. Which
 * events are listed is in the address: the scenario links and the pager
 * are links, and the filter bar's verdict and scenario chips write it.
 * The Model holds only the run in flight and what the last one came to,
 * and the event last moved to or opened.
 *
 * An event's row opens it in a panel beside the screen (`#ui/split`),
 * drawn by the event's own page in its panel layout (`CanaryEventPage`),
 * so an operator triaging the wrong ones stays in the list. Which event is
 * open is in the address (`event`), so a link opens both, Back closes it,
 * and paging and filters keep it. J and K move to the next and previous
 * event (and the panel with them, when one is open), and Esc closes it,
 * only while focus is in the list or the panel and not in a field
 * (`keys`).
 */
import {
  CanaryEventId,
  type CanaryEventSummary,
  type CanaryReport,
  CanaryRun,
  type CanaryScenario,
} from "@durablehooks/api/Canary";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { DateTime, Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import * as Selection from "#lib/selection";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Card, CardContent } from "#ui/card";
import { Code } from "#ui/code";
import { TextLink } from "#ui/link";
import { Filter } from "#ui/filter";
import { FilterBar } from "#ui/filter-bar";
import { Pager } from "#ui/listing";
import { Split, SplitKeys, SplitList, SplitPanel } from "#ui/split";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Stat, Stats } from "#ui/stat";
import { Loading, State } from "#ui/state";
import { Dot } from "#ui/status";
import { Strip, StripCell } from "#ui/strip";
import {
  opensHere,
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { failureOf, Problem } from "../../components/Problem.ts";
import { VerdictMark } from "../../components/Verdict.ts";
import * as Canary from "../../domain/Canary.ts";
import { GetCanary } from "../../queries/GetCanary.ts";
import { ListCanaryEvents } from "../../queries/ListCanaryEvents.ts";
import { CanaryTag, LogTag } from "../../queries/tags.ts";
import {
  AdminRoute,
  CanaryListVerdict,
  canaryEventHref,
  environmentHref,
  href,
} from "../../routes.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";
import { CanaryEventPage } from "./CanaryEventPage.ts";
import { NoCanary, ReadCanaryAgain } from "./CanaryShared.ts";

const CanaryRoute = AdminRoute.subset(["Canary"]);
type CanarySearch = (typeof CanaryRoute.Type)["search"];

export const CanaryPageMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ClickedRunEvery: {},
  ClickedSendOne: { scenario: Schema.String },
  SucceededRun: { run: CanaryRun },
  FailedRun: { message: Schema.String },
  PickedVerdictFilter: { value: Schema.String },
  PickedScenarioFilter: { value: Schema.String },
  /** An event's row was clicked: it opens beside the list. */
  ClickedEvent: { eventId: CanaryEventId },
  /** Esc, or the panel's close. */
  ClosedEvent: {},
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  /** Focus came into the list or the panel, from elsewhere. */
  EnteredList: {},
  /** Focus left the list and the panel. */
  LeftList: {},
});

const isListVerdict = Schema.is(CanaryListVerdict);

/** Each event's link, by the event, for J and K to move focus to. */
const RowRef = Html.ref("CanaryEventRow", "a");

/**
 * The list itself, where focus goes back to when the panel closes and the
 * event's row is not on the page shown (paging keeps an event open).
 */
const ListRef = Html.ref("CanaryEventsList", "table");

/** The events of the page read, as `#lib/selection` moves through them. */
const rowsOf = (
  page: AsyncResult.AsyncResult<
    { readonly events: ReadonlyArray<CanaryEventSummary> },
    unknown
  >,
) =>
  AsyncResult.isSuccess(page)
    ? page.value.events.map((event) => ({ key: event.id, opens: event.id }))
    : [];

/**
 * Moving to an event: its link takes focus, which scrolls it into view and
 * makes Enter open it, and an open panel shows it instead, in the same
 * step of history.
 */
const moveTo = (route: typeof CanaryRoute.Type, eventId: CanaryEventId) => [
  HtmlCommand.Focus.make({ ref: RowRef.at(eventId) }).pipe(Command.asNoop),
  ...(route.search.event === undefined
    ? []
    : [
        Router.patchSearch(AdminRoute, route, { event: eventId }).pipe(
          Command.asNoop,
        ),
      ]),
];

/**
 * Asks the canary to send one event of each scenario named, or of every
 * scenario when none is. No reason is asked for and no question comes
 * before it: a run only sends webhooks into the canary's own environment.
 * It is in the operator log all the same, so the log is read again, and
 * so is the canary, whose report and events now count what was sent.
 */
export class RunCanary extends Command.Service<RunCanary>()(
  "canary/RunCanary",
  {
    args: { scenarios: Schema.optional(Schema.Array(Schema.String)) },
    success: CanaryPageMessage,
    invalidates: () => [CanaryTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ scenarios }) =>
        api.canary
          .run({ payload: scenarios === undefined ? {} : { scenarios } })
          .pipe(
            Effect.match({
              onSuccess: (run) => CanaryPageMessage.SucceededRun({ run }),
              onFailure: (error) =>
                CanaryPageMessage.FailedRun({
                  message: Failure.fromRun(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Which run was asked for: one scenario's, or (`null`) every scenario's. */
const Asked = Schema.Struct({ scenario: Schema.NullOr(Schema.String) });

/** Whether the report has been read and names a canary to run. */
const hasCanary = (
  report: AsyncResult.AsyncResult<
    { readonly report: CanaryReport | null },
    unknown
  >,
): boolean => AsyncResult.isSuccess(report) && report.value.report !== null;

/** The list's address with `patch` applied, from its first page. */
const listHref = (search: CanarySearch, patch: Partial<CanarySearch>) =>
  href(
    AdminRoute.Canary({
      search: { ...search, before: undefined, ...patch },
    }),
  );

export const CanaryPageNoDeps = Html.component({
  name: "CanaryPage",
  props: Schema.Struct({ route: CanaryRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /**
     * The last run asked for. Its outcome is said where it was asked: a
     * round's under the title, one scenario's above the scenarios.
     */
    asked: Schema.NullOr(Asked),
    /** Whether it is not yet answered: one run at a time. */
    running: Schema.Boolean,
    /** What the last run sent, until another is asked for. */
    sent: Schema.NullOr(CanaryRun),
    /** Why the last run did not answer with what it sent. */
    runError: Schema.NullOr(Schema.String),
    /** The event last moved to or opened, which J and K go on from. */
    cursor: Schema.NullOr(CanaryEventId),
    /** Whether focus is in the list or the panel, where J, K and Esc work. */
    keys: Schema.Boolean,
  }),
  message: CanaryPageMessage,
  queries: {
    report: { query: GetCanary, args: () => ({}) },
    // Asked for only once there is a canary to ask.
    events: {
      query: ListCanaryEvents,
      args: ({ props, queries }) =>
        AsyncResult.isSuccess(queries.report) &&
        queries.report.value.report !== null
          ? {
              scenario: props.route.search.scenario,
              verdict: Canary.verdictQuery(props.route.search.verdict),
              before: props.route.search.before,
            }
          : undefined,
    },
  },
}).make({
  init: () => ({
    asked: null,
    running: false,
    sent: null,
    runError: null,
    cursor: null,
    keys: false,
  }),
  update: {
    EnteredList: ($) => ($.model.keys ? $.model : $.evolve({ keys: true })),
    LeftList: ($) => ($.model.keys ? $.evolve({ keys: false }) : $.model),
    // Opening an event, and closing it, is a step of history; moving the
    // panel to another is not, by a key or a click, so Back closes it.
    // A click is in the list, though a browser may not focus a link it
    // clicks (Safari), so the keys work after it either way.
    ClickedEvent: ($, { eventId }) =>
      $.evolve({ cursor: eventId, keys: true }).run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          { event: eventId },
          {
            history:
              $.props.route.search.event === undefined ? "push" : "replace",
          },
        ).pipe(Command.asNoop),
      ),
    ClosedEvent: ($) => {
      const open = $.props.route.search.event;
      return open === undefined
        ? $.model
        : $.evolve({ cursor: open }).run(
            Router.patchSearch(
              AdminRoute,
              $.props.route,
              { event: undefined },
              { history: "push" },
            ).pipe(Command.asNoop),
            // Back on its row, so Enter opens it again; or, paged away
            // from it, on the list, never on nothing.
            HtmlCommand.Focus.make({
              ref: rowsOf($.queries.events).some((row) => row.key === open)
                ? RowRef.at(open)
                : ListRef,
            }).pipe(Command.asNoop),
          );
    },
    PressedNext: ($) => {
      const next = Selection.step(
        rowsOf($.queries.events),
        $.props.route.search.event,
        $.model.cursor,
        1,
      );
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next.key }).run(
            ...moveTo($.props.route, next.key),
          );
    },
    PressedPrevious: ($) => {
      const next = Selection.step(
        rowsOf($.queries.events),
        $.props.route.search.event,
        $.model.cursor,
        -1,
      );
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next.key }).run(
            ...moveTo($.props.route, next.key),
          );
    },
    ClickedRetry: ($) => $.run(ReadCanaryAgain.make()),
    // Only with a canary to run, and one run at a time.
    ClickedRunEvery: ($) =>
      $.model.running || !hasCanary($.queries.report)
        ? $.model
        : $.evolve({
            asked: { scenario: null },
            running: true,
            sent: null,
            runError: null,
          }).run(RunCanary.make({})),
    ClickedSendOne: ($, { scenario }) =>
      $.model.running || !hasCanary($.queries.report)
        ? $.model
        : $.evolve({
            asked: { scenario },
            running: true,
            sent: null,
            runError: null,
          }).run(RunCanary.make({ scenarios: [scenario] })),
    SucceededRun: ($, { run }) =>
      $.evolve({ running: false, sent: run, runError: null }),
    FailedRun: ($, { message }) =>
      $.evolve({ running: false, sent: null, runError: message }),
    // A new choice lists from the newest, and Back undoes it. The default
    // verdict is left out of the address.
    PickedVerdictFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          {
            verdict:
              isListVerdict(value) && value !== "wrong" ? value : undefined,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    PickedScenarioFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          { scenario: value === "" ? undefined : value, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
  },
  head: () => [Head.title("Canary")],
  // Only while focus is in the list or the panel: a letter is typing, or
  // another screen's, anywhere else (WCAG 2.1.4).
  subscriptions: ({ props, model }) => [
    model.keys &&
      HtmlSubscription.shortcuts([
        { key: "j", message: CanaryPageMessage.PressedNext() },
        { key: "k", message: CanaryPageMessage.PressedPrevious() },
        ...(props.route.search.event === undefined
          ? []
          : [{ key: "Escape", message: CanaryPageMessage.ClosedEvent() }]),
      ]),
  ],
  view: (h, model) => {
    const { route, now } = h.props;
    const { search } = route;
    const open = search.event;
    const verdict = search.verdict ?? "wrong";
    const canRun = hasCanary(h.queries.report) && !model.running;
    const roundRunning = model.running && model.asked?.scenario === null;

    const runEvery = Button(h, {
      loading: roundRunning,
      props: canRun ? undefined : { disabled: true },
      onPress: CanaryPageMessage.ClickedRunEvery(),
    })
      .attr(
        "title",
        "Send one event of every scenario now, each checked as it arrives",
      )
      .children(roundRunning ? "Running…" : "Run every scenario");

    /**
     * What the last run came to, where it was asked for: what it sent, or
     * why it did not say.
     */
    const runOutcome = (where: "round" | "scenario") => {
      if (
        model.asked === null ||
        (model.asked.scenario === null) !== (where === "round")
      ) {
        return null;
      }
      if (model.sent !== null) {
        const { events, unsent } = model.sent;
        return Banner(h, { variant: "success", class: cn("items-start") })
          .attr("role", "status")
          .attr("data-slot", "canary-run")
          .children(
            Dot(h, { tone: "success", class: cn("mt-1.5") }),
            h.div.class(cn("min-w-0 flex-1")).children(
              h.p.children(
                h.strong
                  .class(cn("font-semibold"))
                  .children(Canary.sentLine(events.length)),
                events.length === 1
                  ? ", checked as it arrives: "
                  : ", each checked as it arrives: ",
                events.flatMap((event, index) => [
                  index > 0 && ", ",
                  TextLink(h, { href: canaryEventHref(event.id) })
                    .key(event.id)
                    .attr("title", `The event of ${event.scenario} just sent`)
                    .children(event.scenario),
                ]),
                ".",
              ),
              unsent !== null &&
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .attr("data-slot", "canary-unsent")
                  .children(unsent),
            ),
          );
      }
      if (model.runError !== null) {
        return Banner(h, { variant: "destructive", class: cn("items-start") })
          .attr("role", "alert")
          .attr("data-slot", "canary-run")
          .children(
            Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
            h.p.class(cn("min-w-0 flex-1")).children(model.runError),
          );
      }
      return null;
    };

    const quietWarning = (report: CanaryReport) =>
      Banner(h, { variant: "warning", class: cn("items-start") })
        .attr("role", "status")
        .attr("data-slot", "canary-quiet")
        .children(
          Dot(h, { tone: "warning", class: cn("mt-1.5") }),
          h.div
            .class(cn("min-w-0 flex-1"))
            .children(
              h.strong
                .class(cn("font-semibold"))
                .children("The canary may have stopped."),
              h.p
                .class(cn("mt-0.5 text-muted-foreground"))
                .children(
                  report.lastCheckedAt === null
                    ? "It has never checked the events it sent. "
                    : `It last checked the events it sent ${Format.ago(now, report.lastCheckedAt)}, and checks every minute. `,
                  "Until it checks again, nothing it sent is judged, and what it says here is not current.",
                ),
            ),
        );

    const summary = (report: CanaryReport) => {
      const { wrong } = Canary.scenariosWrong(report);
      const environment = Canary.environmentOf(report.target);
      return Card(h, { class: cn("mb-4") }).children(
        CardContent(h, {
          class: cn("flex flex-wrap items-baseline gap-x-6 gap-y-1.5"),
        }).children(
          h.p
            .attr("data-slot", "canary-verdict")
            .class(
              cn(
                "inline-flex items-center gap-2 text-lg font-semibold tracking-tight",
                wrong > 0 && "text-destructive",
              ),
            )
            .children(
              Dot(h, {
                // Green only once something has come out right: a canary
                // that has checked nothing has not shown the service well.
                tone:
                  wrong > 0
                    ? "destructive"
                    : report.scenarios.some((scenario) => scenario.right > 0)
                      ? "success"
                      : "none",
              }),
              Canary.verdictLine(report),
            ),
          h.span.class(cn("flex-1")),
          h.p
            .attr("data-slot", "canary-target")
            .class(cn("min-w-0 text-muted-foreground"))
            .children(
              "A customer of ",
              Code(h, { class: cn("text-foreground") }).children(
                report.target.api,
              ),
              ", sending to ",
              environment === null
                ? Code(h, { class: cn("text-foreground") })
                    .attr("title", "Not an environment's identifier")
                    .children(report.target.environmentId)
                : TextLink(h, { href: environmentHref(environment) }).children(
                    Code(h).children(environment),
                  ),
            ),
          h.p
            .attr("data-slot", "canary-heard")
            .class(cn("basis-full text-xs text-muted-foreground"))
            .children(
              h.span
                .attr(
                  "title",
                  report.lastSentAt === null
                    ? undefined
                    : Format.moment(report.lastSentAt),
                )
                .children(Canary.lastRun(now, report.lastSentAt)),
              " · ",
              h.span
                .attr(
                  "title",
                  report.lastCheckedAt === null
                    ? undefined
                    : Format.moment(report.lastCheckedAt),
                )
                .children(
                  `last checked ${Canary.when(now, report.lastCheckedAt)}`,
                ),
              ` · ${Format.moment(report.from)} to ${Format.moment(report.until)}`,
            ),
        ),
      );
    };

    const totals = (report: CanaryReport) =>
      Stats(h, {
        class: cn("mb-4 grid-cols-6 max-md:grid-cols-3 max-sm:grid-cols-2"),
      }).children(
        Stat(h, {
          label: "Sent",
          value: Format.count(report.sent),
          note: "events in the last 24 hours",
        }),
        Stat(h, {
          label: "Right",
          value: Format.count(report.right),
          note:
            report.sent === 0
              ? "Nothing checked"
              : `${Format.percent(report.right, report.sent)} of those sent`,
        }),
        Stat(h, {
          label: "Open",
          value: Format.count(report.open),
          note: "still being checked",
        }),
        Stat(h, {
          label: "Wrong",
          value: Format.count(report.wrong),
          note:
            report.wrong === 0
              ? "Nothing wrong"
              : `${Format.percent(report.wrong, report.sent)} of those sent`,
        }),
        Stat(h, {
          label: "Repeats",
          value: Format.count(report.repeats),
          note: "not wrong: at least once",
        }),
        Stat(h, {
          label: "First attempt",
          value:
            report.firstAttemptMillis === null
              ? "—"
              : Format.duration(report.firstAttemptMillis.median),
          note:
            report.firstAttemptMillis === null
              ? "None arrived"
              : `median; p99 ${Format.duration(report.firstAttemptMillis.p99)}`,
        }),
      );

    const sendOne = (name: string) => {
      const sending = model.running && model.asked?.scenario === name;
      return Button(h, {
        variant: "outline",
        size: "sm",
        loading: sending,
        props: canRun ? undefined : { disabled: true },
        onPress: CanaryPageMessage.ClickedSendOne({ scenario: name }),
      })
        .attr("aria-label", `Send one event of ${name}`)
        .children(sending ? "Sending…" : "Send one");
    };

    const scenarioRow = (scenario: CanaryScenario) => {
      const narrowed = search.scenario === scenario.name;
      return TableRow(h, { marked: scenario.wrong > 0 })
        .key(scenario.name)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              TextLink(h, {
                href: listHref(search, { scenario: scenario.name }),
                class: cn("font-medium"),
              })
                .attr("aria-current", narrowed ? "true" : undefined)
                .attr("title", `List the events of ${scenario.name}`)
                .children(scenario.name),
              // A narrow window has no column for what must happen.
              h.div
                .class(
                  cn(
                    "text-xs whitespace-normal text-muted-foreground md:hidden",
                  ),
                )
                .children(scenario.expects),
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("max-w-90 py-2"),
          }).children(
            h.div.class(cn("whitespace-normal")).children(scenario.expects),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("max-w-none max-md:max-w-none"),
          }).children(
            Strip(h, {
              label: `${scenario.name}, hour by hour over the last 24 hours`,
            }).children(
              scenario.hours.map((hour) =>
                StripCell(h, {
                  tone: Canary.hourTone(hour),
                  label: Canary.hourLabel(hour),
                }).key(String(DateTime.toEpochMillis(hour.from))),
              ),
            ),
          ),
          TableCell(h, {
            align: "end",
            class: cn("text-muted-foreground"),
          }).children(Format.count(scenario.sent)),
          // A phone keeps room for the button to send one: open is in
          // the totals above.
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.count(scenario.open)),
          TableCell(h, {
            align: "end",
            class: cn(
              scenario.wrong > 0
                ? "font-semibold text-destructive"
                : "text-muted-foreground",
            ),
          }).children(Format.count(scenario.wrong)),
          TableCell(h, { align: "end", class: cn("w-0 py-1.5") }).children(
            sendOne(scenario.name),
          ),
        );
    };

    const scenarios = (report: CanaryReport) =>
      Section(h).children(
        SectionHeader(h, {
          title: "Scenarios",
          description:
            "What the canary sends when it is run, and what must happen to each. A scenario's name lists its events below; Send one sends one of its events now.",
        }),
        runOutcome("scenario"),
        TableFrame(h).children(
          report.scenarios.length === 0
            ? State(h, {
                title: "No scenarios yet",
                text: "The canary has not reported any scenario.",
              })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Scenario"),
                    TableHead(h, { hideBelow: "md" }).children(
                      "What must happen",
                    ),
                    TableHead(h, { hideBelow: "sm" }).children("24 h"),
                    TableHead(h, { align: "end" }).children("Sent"),
                    TableHead(h, { align: "end", hideBelow: "sm" }).children(
                      "Open",
                    ),
                    TableHead(h, { align: "end" }).children("Wrong"),
                    TableHead(h, { align: "end" }).children(
                      h.span.class(cn("sr-only")).children("Send"),
                    ),
                  ),
                ),
                TableBody(h).children(report.scenarios.map(scenarioRow)),
              ),
        ),
      );

    const eventRow = (event: CanaryEventSummary) =>
      TableRow(h, {
        link: true,
        marked: event.verdict === "wrong",
        selected: event.id === open,
      })
        .key(event.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              // Its address opens the list with the event beside it, in a
              // tab of its own too; a plain click opens it here, quietly.
              RowLink(h, {
                href: href(
                  AdminRoute.Canary({ search: { ...search, event: event.id } }),
                ),
                current: event.id === open,
                class: cn("block truncate"),
              })
                .ref(RowRef.at(event.id))
                .on(
                  "click",
                  (click) =>
                    opensHere(click)
                      ? CanaryPageMessage.ClickedEvent({ eventId: event.id })
                      : undefined,
                  { preventDefault: true },
                )
                .attr("title", Format.moment(event.sentAt))
                .children(Format.ago(now, event.sentAt)),
              // A phone has no column for the scenario.
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(event.scenario),
            ),
          ),
          TableCell(h, { hideBelow: "sm" }).children(
            Badge(h).children(event.scenario),
          ),
          TableCell(h).children(VerdictMark(h, event.verdict)),
          TableCell(h, {
            class: cn("max-w-120 py-2 max-md:max-w-60"),
          }).children(
            event.finding === null
              ? h.span.class(cn("text-faint-foreground")).children("—")
              : h.div
                  .class(cn("whitespace-normal"))
                  .attr("data-slot", "finding")
                  .children(event.finding),
          ),
        );

    const scenarioNames = (report: CanaryReport) => {
      const names = report.scenarios.map((scenario) => scenario.name);
      // One the address names that the report no longer has is still shown.
      return search.scenario !== undefined && !names.includes(search.scenario)
        ? [...names, search.scenario]
        : names;
    };

    const events = (report: CanaryReport) =>
      Section(h).children(
        SectionHeader(h, {
          title: "Events",
          description:
            verdict === "all"
              ? "Every event the canary keeps, newest first."
              : verdict === "wrong"
                ? "The ones that came out wrong, newest first. The canary keeps those that came out right for a week."
                : verdict === "open"
                  ? "The ones still being checked, newest first."
                  : "The ones that came out right, newest first. The canary keeps them for a week.",
        }),
        FilterBar(h).children(
          Filter(h, {
            key: "verdict",
            props: {
              label: "Verdict",
              value: verdict,
              defaultValue: "wrong",
              choices: Canary.listVerdicts.map((each) => ({
                value: each.verdict,
                label: each.label,
              })),
            },
            onEmit: {
              Picked: ({ value }) =>
                CanaryPageMessage.PickedVerdictFilter({ value }),
            },
          }),
          Filter(h, {
            key: "scenario",
            props: {
              label: "Scenario",
              value: search.scenario ?? "",
              choices: [
                { value: "", label: "Every scenario" },
                ...scenarioNames(report).map((name) => ({
                  value: name,
                  label: name,
                })),
              ],
            },
            onEmit: {
              Picked: ({ value }) =>
                CanaryPageMessage.PickedScenarioFilter({ value }),
            },
          }),
        ),
        TableFrame(h).children(
          AsyncResult.match(h.queries.events, {
            onInitial: () => Loading(h),
            onFailure: (failed) =>
              Problem(h, failureOf(failed), CanaryPageMessage.ClickedRetry()),
            onSuccess: ({ value: page }) =>
              page.events.length === 0
                ? [
                    State(h, Canary.emptyEvents(search)),
                    // An older page that came back empty still leads back.
                    search.before !== undefined &&
                      Pager(h, { newest: listHref(search, {}), older: null }),
                  ]
                : [
                    Table(h)
                      .ref(ListRef)
                      .attr("tabindex", "-1")
                      .children(
                        TableHeader(h).children(
                          h.tr.children(
                            TableHead(h).children("Sent"),
                            TableHead(h, { hideBelow: "sm" }).children(
                              "Scenario",
                            ),
                            TableHead(h).children("Verdict"),
                            TableHead(h).children("Finding"),
                          ),
                        ),
                        TableBody(h).children(page.events.map(eventRow)),
                      ),
                    SplitKeys(h, { class: cn("mx-4 mb-2.5") }),
                    Pager(h, {
                      newest:
                        search.before === undefined
                          ? null
                          : listHref(search, {}),
                      older:
                        page.next === null
                          ? null
                          : href(
                              AdminRoute.Canary({
                                search: { ...search, before: page.next },
                              }),
                            ),
                    }),
                  ],
          }),
        ),
      );

    const screen = Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Canary",
        description:
          "A customer of this deployment that knows what it sent, and says whether the service did right by each event.",
        actions: runEvery,
      }),
      runOutcome("round"),
      AsyncResult.match(h.queries.report, {
        onInitial: () => TableFrame(h).children(Loading(h)),
        onFailure: (failed) =>
          TableFrame(h).children(
            Problem(h, failureOf(failed), CanaryPageMessage.ClickedRetry()),
          ),
        onSuccess: ({ value: { report } }) =>
          report === null
            ? NoCanary(h)
            : [
                Canary.mayHaveStopped(now, report) && quietWarning(report),
                summary(report),
                totals(report),
                scenarios(report),
                events(report),
              ],
      }),
    );

    // The keys work while focus is anywhere in the list or the panel.
    return Split(h, { open: open !== undefined })
      .on("focusin", ({ within }) =>
        within ? undefined : CanaryPageMessage.EnteredList(),
      )
      .on("focusout", ({ within }) =>
        within ? undefined : CanaryPageMessage.LeftList(),
      )
      .children(
        SplitList(h, { open: open !== undefined }).children(screen),
        open !== undefined &&
          SplitPanel(h, { label: "The event" }).children(
            // Keyed by the event: another is a fresh panel.
            CanaryEventPage(h, {
              key: open,
              props: {
                route: AdminRoute.CanaryEvent({ params: { eventId: open } }),
                now,
                layout: "panel",
              },
              onEmit: { Closed: () => CanaryPageMessage.ClosedEvent() },
            }),
          ),
      );
  },
});

export const CanaryPage = CanaryPageNoDeps.pipe(
  Component.provide([
    GetCanary.layer,
    ListCanaryEvents.layer,
    ReadCanaryAgain.layer,
    RunCanary.layer,
  ]),
);
