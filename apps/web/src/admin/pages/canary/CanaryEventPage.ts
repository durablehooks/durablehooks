/**
 * One of the canary's events: whether the service did right by it, and
 * every step of the check, each with three accounts side by side: what
 * was expected, what the canary saw for itself, and what the service's
 * API says happened. A wrong step is marked, with what is wrong with it.
 *
 * The sentences are the canary's, shown as it wrote them; the moments
 * beside them are written here, in UTC. The environment the event was sent
 * to is the report's (`target`), so the report is read too, as the list's
 * screen reads it: it is in the cache when the operator came from there.
 *
 * It is drawn in two places (`layout`): on the event's own page, and in
 * the panel beside the Canary screen's list of events (`#ui/split`), with
 * the same reads, laid out for the panel's width: a bar with the event's
 * name, its own page and a close, and each step's three accounts under
 * its name rather than in columns. Which event is open is the list's (its
 * address); the panel only says it was asked to close (`Closed`).
 */
import type {
  CanaryEvent,
  CanaryReport,
  CanaryStep,
} from "@durablehooks/api/Canary";
import { Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import * as Icons from "#ui/icons";
import { SplitPanelBar, SplitPanelBody } from "#ui/split";
import { TextLink } from "#ui/link";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import {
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
import { GetCanaryEvent } from "../../queries/GetCanaryEvent.ts";
import { AdminRoute, environmentHref, href } from "../../routes.ts";
import { NoCanary, ReadCanaryAgain } from "./CanaryShared.ts";

const CanaryEventRoute = AdminRoute.subset(["CanaryEvent"]);

/** Where it is drawn: on its own page, or in the panel beside the list. */
export const CanaryEventLayout = Schema.Literals(["page", "panel"]);

export const CanaryEventPageEvents = UiSchema.TaggedEnum({
  /** The panel's close was pressed: the list closes it. */
  Closed: {},
});

export const CanaryEventPageMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ClickedClose: {},
});

/**
 * The heading line: what is wrong, or where the event stands. An open event
 * may be past its deadline, its last checks still to be made (the API still
 * to be read, a late attempt's grace still running).
 */
export const headline = (
  event: Pick<CanaryEvent, "verdict" | "finding" | "deadline">,
  now: DateTime.Utc,
): string => {
  switch (event.verdict) {
    case "wrong":
      return event.finding ?? "The service did not do what it must";
    case "open":
      return DateTime.isLessThan(now, event.deadline)
        ? "Still inside its deadline"
        : "Past its deadline, still being checked";
    case "right":
      return "The service did what it must";
  }
};

export const CanaryEventPageNoDeps = Html.component({
  name: "CanaryEventPage",
  props: Schema.Struct({
    route: CanaryEventRoute,
    now: Schema.DateTimeUtc,
    layout: CanaryEventLayout,
  }),
  model: Schema.Struct({}),
  message: CanaryEventPageMessage,
  events: CanaryEventPageEvents,
  queries: {
    report: { query: GetCanary, args: () => ({}) },
    event: {
      query: GetCanaryEvent,
      args: ({ props }) => ({ eventId: props.route.params.eventId }),
    },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedRetry: ($) => $.run(ReadCanaryAgain.make()),
    ClickedClose: ($) => $.emit(CanaryEventPageEvents.Closed()),
  },
  // In a panel the document is still the list's.
  head: ({ queries, props }) =>
    props.layout === "page"
      ? [
          Head.title(
            AsyncResult.isSuccess(queries.event)
              ? `${queries.event.value.scenario}: ${headline(queries.event.value, props.now)}`
              : "Canary event",
          ),
        ]
      : [],
  view: (h) => {
    const { route, now, layout } = h.props;
    const { eventId } = route.params;
    const inPanel = layout === "panel";
    const list = href(AdminRoute.Canary({ search: {} }));
    const report: CanaryReport | null | undefined = AsyncResult.isSuccess(
      h.queries.report,
    )
      ? h.queries.report.value.report
      : undefined;

    // The panel's bar names the event instead.
    const crumbs = () =>
      !inPanel &&
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: list }).children("Canary"),
        BreadcrumbSeparator(h),
        // The canary's names say when and what (`20261130T1201Z-retry-00`),
        // so the whole of one is shown, cut only where the window is narrow.
        BreadcrumbCurrent(h).children(
          Code(h).attr("title", eventId).children(eventId),
        ),
      );

    /** A moment beside the canary's words, with the whole of it on hover. */
    const at = (time: DateTime.Utc) =>
      h.span.attr("title", Format.moment(time)).children(Format.clock(time));

    const environment = () => {
      if (report === undefined) {
        return h.span.class(cn("text-muted-foreground")).children("…");
      }
      if (report === null) {
        return h.span.class(cn("text-muted-foreground")).children("Unknown");
      }
      const id = Canary.environmentOf(report.target);
      return id === null
        ? Code(h)
            .attr("title", "Not an environment's identifier")
            .children(report.target.environmentId)
        : TextLink(h, { href: environmentHref(id) }).children(
            Code(h).children(id),
          );
    };

    const facts = (event: CanaryEvent) =>
      Details(h, { class: cn("mb-7") }).children(
        Detail(h, {
          label: "Scenario",
          value: TextLink(h, {
            href: href(
              AdminRoute.Canary({
                search: { scenario: event.scenario, verdict: "all" },
              }),
            ),
          }).children(event.scenario),
        }),
        Detail(h, {
          label: "What must happen",
          value: h.span.class(cn("whitespace-normal")).children(event.expects),
        }),
        Detail(h, {
          label: "Sent",
          value: `${Format.moment(event.sentAt)} (${Format.ago(now, event.sentAt)})`,
        }),
        Detail(h, {
          label: "Source",
          value: Code(h).children(event.source),
        }),
        Detail(h, {
          label: "Request",
          value:
            event.requestId === null
              ? h.span
                  .class(cn("text-muted-foreground"))
                  .children("Ingest did not accept it")
              : Code(h).children(event.requestId),
          title: event.requestId ?? undefined,
        }),
        Detail(h, {
          label: "Environment",
          value: environment(),
        }),
        Detail(h, {
          label: "Deadline",
          value: Format.moment(event.deadline),
        }),
        Detail(h, {
          label: "Last checked",
          value:
            event.checkedAt === null
              ? h.span.class(cn("text-muted-foreground")).children("Not yet")
              : `${Format.moment(event.checkedAt)} (${Format.ago(now, event.checkedAt)})`,
        }),
        Detail(h, {
          label: "Event",
          value: Code(h).children(event.id),
          title: event.id,
        }),
      );

    /** Text, or a dash for nothing; a moment under it when there is one. */
    const account = (
      text: string | null,
      moment: DateTime.Utc | null,
      empty: string,
    ) =>
      h.div
        .class(cn("min-w-0 whitespace-normal"))
        .children(
          text === null
            ? h.span.class(cn("text-faint-foreground")).children(empty)
            : text,
          moment !== null &&
            h.div
              .class(cn("text-xs text-muted-foreground tabular-nums"))
              .children(at(moment)),
        );

    const stepVerdict = (step: CanaryStep) =>
      step.verdict === "right"
        ? Status(h, { class: cn("text-muted-foreground") })
            .attr("data-verdict", "right")
            .children(Dot(h, { tone: "success" }), "Right")
        : step.verdict === "open"
          ? VerdictMark(h, "open")
          : h.div
              .class(cn("font-medium whitespace-normal text-destructive"))
              .attr("data-verdict", "wrong")
              .children(step.finding ?? "Wrong");

    const stepRow = (step: CanaryStep, index: number) => {
      const window = Canary.stepWindow(step);
      return TableRow(h, { marked: step.verdict === "wrong" })
        .key(`${index}:${step.name}`)
        .children(
          TableCell(h, { class: cn("py-2 align-top") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("font-medium")).children(step.name),
              step.destination !== null &&
                h.div
                  .class(cn("text-xs text-muted-foreground"))
                  .children("to ", Code(h).children(step.destination)),
              // A phone has no columns for the three accounts, and a narrow
              // window none for the API's: they go here, each below the
              // width its column appears at.
              // So does a panel, at any width.
              h.dl
                .class(
                  cn(
                    "mt-1 grid gap-0.5 text-xs whitespace-normal text-muted-foreground md:hidden",
                    inPanel && "md:grid",
                  ),
                )
                .children(
                  h.dt
                    .class(cn("sr-only sm:hidden", inPanel && "sm:block"))
                    .children("Expected"),
                  h.dd
                    .class(cn("sm:hidden", inPanel && "sm:block"))
                    .children(step.expected, window !== null && ` (${window})`),
                  h.dt
                    .class(cn("sr-only sm:hidden", inPanel && "sm:block"))
                    .children("The canary saw"),
                  h.dd
                    .class(cn("sm:hidden", inPanel && "sm:block"))
                    .children(
                      step.sawAt === null
                        ? "Saw: "
                        : `Saw at ${Format.clock(step.sawAt)}: `,
                      step.saw ?? "nothing",
                    ),
                  // Nothing to say is left out, not shown as a dash.
                  step.said !== null &&
                    h.dt.class(cn("sr-only")).children("Durablehooks says"),
                  step.said !== null && h.dd.children(`Says: ${step.said}`),
                ),
            ),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("py-2 align-top", inPanel && "hidden"),
          }).children(
            h.div
              .class(cn("min-w-0 whitespace-normal"))
              .children(
                step.expected,
                window !== null &&
                  h.div
                    .class(cn("text-xs text-muted-foreground tabular-nums"))
                    .attr("data-slot", "window")
                    .children(window),
              ),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("py-2 align-top", inPanel && "hidden"),
          }).children(account(step.saw, step.sawAt, "Nothing yet")),
          TableCell(h, {
            hideBelow: "md",
            class: cn("py-2 align-top", inPanel && "hidden"),
          }).children(account(step.said, null, "—")),
          TableCell(h, {
            align: "end",
            class: cn("py-2 align-top"),
          }).children(stepVerdict(step)),
        );
    };

    const steps = (event: CanaryEvent) =>
      Section(h).children(
        SectionHeader(h, {
          title: "Steps",
          description:
            "What was expected was written when the event was sent. What the canary saw comes from its receivers; what Durablehooks says, from reading the API.",
        }),
        TableFrame(h).children(
          event.steps.length === 0
            ? State(h, {
                title: "No steps",
                text: "The canary has not said what to check of this event.",
              })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Step"),
                    TableHead(h, {
                      hideBelow: "sm",
                      class: cn(inPanel && "hidden"),
                    }).children("Expected"),
                    TableHead(h, {
                      hideBelow: "sm",
                      class: cn(inPanel && "hidden"),
                    }).children("The canary saw"),
                    TableHead(h, {
                      hideBelow: "md",
                      class: cn(inPanel && "hidden"),
                    }).children("Durablehooks says"),
                    TableHead(h, { align: "end" }).children("Verdict"),
                  ),
                ),
                TableBody(h).children(event.steps.map(stepRow)),
              ),
        ),
      );

    const loaded = (event: CanaryEvent) => {
      // A finding is a sentence of the canary's, often longer than a phone
      // is wide: it wraps rather than being cut, as a name would be.
      const title = h.span
        .class(
          cn(
            "whitespace-normal",
            event.verdict === "wrong" && "text-destructive",
          ),
        )
        .children(headline(event, now));
      const description = `An event of ${event.scenario}, sent ${Format.ago(now, event.sentAt)}.`;
      return [
        crumbs(),
        // In a panel the list's screen has the page's heading.
        inPanel
          ? h.div
              .class(cn("mb-4.5"))
              .children(
                h.div
                  .class(cn("flex items-center gap-2.5"))
                  .children(
                    h.h2
                      .class(cn("text-lg font-semibold tracking-tight"))
                      .children(title),
                    VerdictMark(h, event.verdict),
                  ),
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(description),
              )
          : PageHeader(h, {
              title,
              beside: VerdictMark(h, event.verdict),
              description,
            }),
        facts(event),
        steps(event),
      ];
    };

    const back = () =>
      h.a
        .class(buttonVariants({ variant: "outline", size: "sm" }))
        .attr("href", list)
        .children("Open the canary");

    const content =
      report === null
        ? [crumbs(), NoCanary(h)]
        : AsyncResult.match(h.queries.event, {
            onInitial: () => [crumbs(), Loading(h)],
            onFailure: (failed) => {
              const failure = failureOf(failed);
              return [
                crumbs(),
                TableFrame(h).children(
                  failure?.reason === "not-found"
                    ? State(h, {
                        alert: true,
                        title: "No such event",
                        text: "The canary does not have it. It keeps events that came out right for a week, so an older one is gone.",
                        action: back(),
                      })
                    : Problem(
                        h,
                        failure,
                        CanaryEventPageMessage.ClickedRetry(),
                      ),
                ),
              ];
            },
            onSuccess: ({ value }) => loaded(value),
          });

    if (inPanel) {
      return h.div.children(
        SplitPanelBar(h).children(
          Code(h, { class: cn("min-w-0 truncate text-muted-foreground") })
            .attr("title", eventId)
            .children(eventId),
          h.span.class(cn("flex-1")),
          h.a
            .class(buttonVariants({ variant: "ghost", size: "icon-sm" }))
            .attrs({
              href: href(route),
              "aria-label": "Open on its own page",
              title: "Open on its own page",
            })
            .children(Icons.ExternalLink(h)),
          Button(h, {
            variant: "ghost",
            size: "icon-sm",
            onPress: CanaryEventPageMessage.ClickedClose(),
          })
            .attrs({ "aria-label": "Close", title: "Close (Esc)" })
            .children(Icons.X(h, 16)),
        ),
        SplitPanelBody(h).children(content),
      );
    }

    return Page(h, { width: "full" }).children(content);
  },
});

export const CanaryEventPage = CanaryEventPageNoDeps.pipe(
  Component.provide([
    GetCanary.layer,
    GetCanaryEvent.layer,
    ReadCanaryAgain.layer,
  ]),
);
