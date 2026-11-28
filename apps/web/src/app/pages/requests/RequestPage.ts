/**
 * One request: what was received, exactly as it arrived, and what became
 * of each delivery it was given.
 */
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Tabs } from "@effect/ui-kit";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { buttonVariants } from "#ui/button";
import { Card, CardHeader, CardRow, CardTitle } from "#ui/card";
import { Code, CodeBlock, Method, syntax } from "#ui/code";
import { Fact, Facts, Key, KeyValues, Value } from "#ui/list";
import { Page, PageHeader } from "#ui/page";
import { Loading, Note, State } from "#ui/state";
import { Dot, type Tone } from "#ui/status";
import { TabsIndicator, TabsList, TabsPanel, TabsTab } from "#ui/tabs";
import { Timeline, TimelineItem, TimelineNote } from "#ui/timeline";
import { CopyButton } from "../../components/CopyButton.ts";
import { DeliverySummary, failureOf, Problem } from "../../components/Parts.ts";
import * as Curl from "../../domain/Curl.ts";
import * as Format from "../../domain/Format.ts";
import * as Json from "../../domain/Json.ts";
import { GetRequest, GetRequestDeliveries } from "../../queries/GetRequest.ts";
import { AppRoute, href } from "../../routes.ts";

const RequestRoute = AppRoute.subset(["Request"]);

const Pane = Schema.Literals(["body", "headers"]);

export const RequestPageMessage = UiSchema.TaggedEnum({
  ClickedPane: { pane: Pane },
});

const isPane = Schema.is(Pane);

const tones: Readonly<Record<DeliveryDetail["delivery"]["status"], Tone>> = {
  delivered: "success",
  failed: "destructive",
  pending: "warning",
};

/** What a destination's answer says about why an attempt failed. */
const why = (attempt: Attempt): string | null => {
  switch (attempt.outcome._tag) {
    case "Responded": {
      if (attempt.outcome.status >= 200 && attempt.outcome.status < 300) {
        return null;
      }
      const said = Json.text(attempt.outcome.bodyExcerpt)?.trim() ?? "";
      const reason = Format.reason(attempt.outcome.status);
      // The first line of what the destination said is usually the error.
      const line = said.split("\n")[0]?.slice(0, 160) ?? "";
      return [reason, line].filter((part) => part !== "").join(" · ") || null;
    }
    case "Unreachable":
      return attempt.outcome.reason;
    case "TimedOut":
      return `No answer after ${Format.duration(attempt.outcome.afterMillis)}`;
  }
};

export const RequestPageNoDeps = Html.component({
  name: "RequestPage",
  props: Schema.Struct({
    route: RequestRoute,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
  }),
  model: Schema.Struct({ pane: Pane }),
  message: RequestPageMessage,
  queries: {
    request: { query: GetRequest, args: ({ props }) => props.route.params },
    deliveries: {
      query: GetRequestDeliveries,
      args: ({ props }) => props.route.params,
    },
  },
}).make({
  init: () => ({ pane: "body" as const }),
  update: {
    ClickedPane: ($, { pane }) => $.evolve({ pane }),
  },
  head: ({ props }) => [Head.title(props.route.params.requestId)],
  view: (h, model) => {
    const { route, ingest } = h.props;
    const { environmentId, requestId } = route.params;
    const requests = href(AppRoute.Requests({ params: { environmentId } }));

    const attemptLine = (attempt: Attempt) => {
      const explained = why(attempt);
      return TimelineItem(h, {
        tone: explained === null ? "success" : "destructive",
      })
        .key(attempt.id)
        .children(
          h.span.children(`Attempt ${attempt.number}`),
          attempt.outcome._tag === "Responded" &&
            Code(h).children(String(attempt.outcome.status)),
          h.span
            .class(cn("text-muted-foreground"))
            .children(Format.duration(attempt.durationMillis)),
          h.span.class(cn("flex-1")),
          Code(h, { class: "text-faint-foreground" })
            .attr("title", Format.moment(attempt.startedAt))
            .children(Format.clock(attempt.startedAt)),
          explained !== null && TimelineNote(h).children(explained),
        );
    };

    const deliveryCard = ({ delivery, attempts }: DeliveryDetail) =>
      CardRow(h)
        .key(delivery.id)
        .children(
          h.div
            .class(cn("flex items-center gap-2"))
            .children(
              Dot(h, { tone: tones[delivery.status] }),
              h.b.class(cn("font-medium")).children(delivery.destination),
              h.span.class(cn("flex-1")),
              h.span
                .class(cn("text-muted-foreground"))
                .children(
                  delivery.status === "pending"
                    ? "Pending"
                    : delivery.status === "delivered"
                      ? attempts.length > 1
                        ? `Delivered on attempt ${attempts.length}`
                        : "Delivered"
                      : "Failed",
                ),
            ),
          Code(h, {
            class: "mt-0.5 mb-2.5 ml-4 block truncate text-muted-foreground",
          })
            .attr("title", delivery.url)
            .children(delivery.url),
          attempts.length === 0
            ? h.p
                .class(cn("ml-4 text-xs text-muted-foreground"))
                .children("No attempt has been made yet.")
            : Timeline(h).children(attempts.map(attemptLine)),
        );

    /** A line in the place of a body there is nothing to show of. */
    const note = (text: string) => Note(h).children(text);

    const body = (request: ReceivedRequest) => {
      const shown = Json.show(request.body);
      switch (shown._tag) {
        case "Empty":
          return note("The request had no body.");
        case "Binary":
          return note(
            `${Format.bytes(shown.size)} that are not text. The CLI prints them as base64: dh requests get ${request.id} --json`,
          );
        case "Json":
          return CodeBlock(h).children(
            shown.tokens.map((token, index) =>
              token.kind === "space"
                ? token.text
                : h.span
                    .key(String(index))
                    .class(cn(syntax[token.kind]))
                    .children(token.text),
            ),
          );
        case "Text":
          return [
            CodeBlock(h).children(shown.text),
            shown.cut &&
              note(
                `Only the first ${Format.count(Json.maxShown)} characters are shown.`,
              ),
          ];
      }
    };

    const headers = (request: ReceivedRequest) =>
      KeyValues(h).children(
        Object.entries(request.headers)
          .sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([name, value]) => [
            Key(h).key(`${name}:name`).children(name),
            Value(h).key(`${name}:value`).attr("title", value).children(value),
          ]),
      );

    /**
     * The request as it arrived, in two panes. The tabs sit in the card's
     * head, and the line under the current one lies on the head's own rule.
     */
    const received = (request: ReceivedRequest) =>
      Tabs(h, {
        props: {
          value: model.pane,
          tabs: Pane.literals.map((value) => ({ value })),
        },
        onEmit: {
          Selected: ({ value }) =>
            isPane(value)
              ? RequestPageMessage.ClickedPane({ pane: value })
              : undefined,
        },
        view: (tabs) => {
          const tab = (pane: typeof Pane.Type, label: string, count?: number) =>
            TabsTab(h, tabs, {
              value: pane,
              class: cn(
                "group-data-[variant=underline]/tabs-list:h-11 data-[active]:font-semibold",
              ),
            }).children(
              label,
              count !== undefined && [
                " ",
                h.span
                  .class(cn("font-normal text-faint-foreground"))
                  .children(String(count)),
              ],
            );
          return tabs.root(Card(h, { class: "overflow-hidden" })).children(
            CardHeader(h, { class: "py-0 pr-3 pl-1" }).children(
              TabsList(h, tabs, {
                class: cn("gap-0 data-[orientation=horizontal]:border-b-0"),
              }).children(
                tab("body", "Body"),
                tab("headers", "Headers", Object.keys(request.headers).length),
                TabsIndicator(h, tabs),
              ),
              h.span.class(cn("flex-1")),
              model.pane === "body" &&
                Json.text(request.body) !== null &&
                request.body.byteLength > 0 &&
                CopyButton(h, {
                  key: "body",
                  props: {
                    text: Json.text(request.body) ?? "",
                    label: "Copy the body",
                  },
                }),
            ),
            // Only the pane being read is drawn: a body can be long.
            TabsPanel(h, tabs, { value: "body" })?.children(
              model.pane === "body" && body(request),
            ),
            TabsPanel(h, tabs, { value: "headers" })?.children(
              model.pane === "headers" && headers(request),
            ),
          );
        },
      });

    return Page(h).children(
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: requests }).children("Requests"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(Code(h).children(requestId)),
        CopyButton(h, {
          key: "id",
          props: { text: requestId, label: "Copy the identifier" },
        }),
      ),
      AsyncResult.match(h.queries.request, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: request }) => {
          const path =
            request.query === ""
              ? request.path
              : `${request.path}?${request.query}`;
          const owed = AsyncResult.isSuccess(h.queries.deliveries)
            ? h.queries.deliveries.value
            : undefined;
          const counts = { pending: 0, delivered: 0, failed: 0 };
          for (const { delivery } of owed ?? []) counts[delivery.status] += 1;

          return [
            PageHeader(h, {
              title: [
                Method(h, { class: "text-sm" }).children(request.method),
                path,
              ],
              beside:
                request.source !== null && Badge(h).children(request.source),
              actions: CopyButton(h, {
                key: "curl",
                props: {
                  text: Curl.command(`${ingest}${path}`, request),
                  label: "Copy this request as a curl command",
                  caption: "Copy as cURL",
                },
              }),
            }),
            Facts(h).children(
              Fact(h, {
                label: "Received",
                value: Format.moment(request.receivedAt),
              }),
              Fact(h, {
                label: "Deliveries",
                value: owed === undefined ? "…" : DeliverySummary(h, counts),
              }),
              Fact(h, {
                label: "Size",
                value: [
                  Format.bytes(request.body.byteLength),
                  request.headers["content-type"],
                ]
                  .filter((part) => part !== undefined)
                  .join(" · "),
              }),
              Fact(h, { label: "Source", value: request.source ?? "None" }),
            ),
            h.div
              .class(
                cn("grid grid-cols-11 items-start gap-4 max-md:grid-cols-1"),
              )
              .children(
                Card(h, { class: "col-span-5 max-md:col-span-1" }).children(
                  CardHeader(h).children(CardTitle(h).children("Deliveries")),
                  AsyncResult.match(h.queries.deliveries, {
                    onInitial: () => Loading(h),
                    onFailure: (failed) => Problem(h, failureOf(failed)),
                    onSuccess: ({ value }) =>
                      value.length === 0
                        ? State(h, {
                            title: "Sent nowhere",
                            text:
                              request.source === null
                                ? "The path names no source, so no connection could match it."
                                : `No connection sent "${request.source}" anywhere when this arrived.`,
                            action: h.a
                              .class(
                                buttonVariants({
                                  variant: "outline",
                                  size: "sm",
                                }),
                              )
                              .attr(
                                "href",
                                href(
                                  AppRoute.Connections({
                                    params: { environmentId },
                                  }),
                                ),
                              )
                              .children("See connections"),
                          })
                        : value.map(deliveryCard),
                  }),
                ),
                h.div
                  .class(cn("col-span-6 min-w-0 max-md:col-span-1"))
                  .children(received(request)),
              ),
          ];
        },
      }),
    );
  },
});

export const RequestPage = RequestPageNoDeps.pipe(
  Component.provide([GetRequest.layer, GetRequestDeliveries.layer]),
);
