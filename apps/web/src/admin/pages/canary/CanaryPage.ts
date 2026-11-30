/**
 * The Canary screen: a status page for the service, as one customer that
 * knows what it sent sees it. It reads top to bottom as an operator asks:
 * is anything wrong, and is the canary itself still running; how many
 * events, and how fast; which scenarios, hour by hour; and then the events
 * themselves, by default the wrong ones, each opening its steps.
 *
 * A canary that has stopped sends nothing, and so finds nothing wrong: the
 * screen says so above everything when it has not sent or checked for
 * five minutes, since until it does the counts say nothing about the
 * service.
 *
 * A deployment without a canary is told what one is and how to give it
 * one; the list is then not asked for. Which events are listed is in the
 * address, so the scenario links, the verdict and the pager are all links.
 * Nothing here changes anything, so the Model is empty.
 */
import type {
  CanaryEventSummary,
  CanaryReport,
  CanaryScenario,
} from "@durablehooks/api/Canary";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Card, CardContent } from "#ui/card";
import { Code } from "#ui/code";
import { TextLink } from "#ui/link";
import { Filters, Pager } from "#ui/listing";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
import { Loading, State } from "#ui/state";
import { Dot } from "#ui/status";
import { Strip, StripCell } from "#ui/strip";
import {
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
import { CanaryTag } from "../../queries/tags.ts";
import {
  AdminRoute,
  canaryEventHref,
  environmentHref,
  href,
} from "../../routes.ts";

const CanaryRoute = AdminRoute.subset(["Canary"]);
type CanarySearch = (typeof CanaryRoute.Type)["search"];

/** The settings that give a deployment a canary, on the admin Worker. */
export const canaryUrlSetting = "DURABLEHOOKS_CANARY_URL";
export const canaryTokenSetting = "DURABLEHOOKS_CANARY_TOKEN";

export const CanaryPageMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
});

/** Reads the canary again, after it did not answer. */
export class ReadCanaryAgain extends Command.Service<ReadCanaryAgain>()(
  "canary/ReadCanaryAgain",
  { invalidates: () => [CanaryTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** The list's address with `patch` applied, from its first page. */
const listHref = (search: CanarySearch, patch: Partial<CanarySearch>) =>
  href(
    AdminRoute.Canary({
      search: { ...search, before: undefined, ...patch },
    }),
  );

/**
 * What a deployment without a canary is shown: what one is, and the two
 * settings that give it one. Shared with the event's screen.
 */
export const NoCanary = <M>(h: Html.H<M>) => {
  const named = (text: string) =>
    Code(h, { class: cn("font-medium text-foreground") }).children(text);
  return Banner(h, { class: cn("block") })
    .attr("data-slot", "no-canary")
    .children(
      h.strong
        .class(cn("block font-semibold text-foreground"))
        .children("This deployment has no canary."),
      h.p
        .class(cn("mt-1"))
        .children(
          "A canary is a customer of the service that knows what it sent. It keeps sending events in named scenarios, each with what must happen to it, and checks every one, so it can say whether the service did the right thing.",
        ),
      h.p
        .class(cn("mt-1"))
        .children(
          "To show one here, set ",
          named(canaryUrlSetting),
          " to the canary's address and ",
          named(canaryTokenSetting),
          " to the token it was deployed with, on the admin Worker, and deploy.",
        ),
    );
};

export const CanaryPageNoDeps = Html.component({
  name: "CanaryPage",
  props: Schema.Struct({ route: CanaryRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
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
  init: () => ({}),
  update: {
    ClickedRetry: ($) => $.run(ReadCanaryAgain.make()),
  },
  head: () => [Head.title("Canary")],
  view: (h) => {
    const { route, now } = h.props;
    const { search } = route;
    const verdict = search.verdict ?? "wrong";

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
                  report.lastSentAt === null
                    ? "It has never sent an event"
                    : `It last sent an event ${Format.ago(now, report.lastSentAt)}`,
                  report.lastCheckedAt === null
                    ? ", and has never checked one. "
                    : ` and last checked ${Format.ago(now, report.lastCheckedAt)}. `,
                  "Until it sends again, these counts say nothing about the service.",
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
                .children(`Last sent ${Canary.when(now, report.lastSentAt)}`),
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
          TableCell(h, {
            align: "end",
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
        );
    };

    const scenarios = (report: CanaryReport) =>
      Section(h).children(
        SectionHeader(h, {
          title: "Scenarios",
          description:
            "What the canary keeps sending, and what must happen to each. A scenario's name lists its events below.",
        }),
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
                    TableHead(h, { align: "end" }).children("Open"),
                    TableHead(h, { align: "end" }).children("Wrong"),
                  ),
                ),
                TableBody(h).children(report.scenarios.map(scenarioRow)),
              ),
        ),
      );

    const eventRow = (event: CanaryEventSummary) =>
      TableRow(h, { link: true, marked: event.verdict === "wrong" })
        .key(event.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              RowLink(h, {
                href: canaryEventHref(event.id),
                class: cn("block truncate"),
              })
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
        Filters(h).children(
          Segmented(h, { label: "Verdict" }).children(
            Canary.listVerdicts.map((each) =>
              SegmentedLink(h, {
                href: listHref(search, {
                  // The default is left out of the address.
                  verdict: each.verdict === "wrong" ? undefined : each.verdict,
                }),
                current: verdict === each.verdict,
              })
                .key(each.verdict)
                .children(each.label),
            ),
          ),
          Segmented(h, { label: "Scenario", class: cn("flex-wrap") }).children(
            SegmentedLink(h, {
              href: listHref(search, { scenario: undefined }),
              current: search.scenario === undefined,
            })
              .key("")
              .children("Every scenario"),
            scenarioNames(report).map((name) =>
              SegmentedLink(h, {
                href: listHref(search, { scenario: name }),
                current: search.scenario === name,
              })
                .key(name)
                .children(name),
            ),
          ),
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
                    Table(h).children(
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

    return Page(h).children(
      PageHeader(h, {
        title: "Canary",
        description:
          "A customer of this deployment that knows what it sent, and says whether the service did right by each event.",
      }),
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
  },
});

export const CanaryPage = CanaryPageNoDeps.pipe(
  Component.provide([
    GetCanary.layer,
    ListCanaryEvents.layer,
    ReadCanaryAgain.layer,
  ]),
);
